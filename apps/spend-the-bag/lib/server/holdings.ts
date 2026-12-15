import { AsyncLocalStorage } from "node:async_hooks";
import "server-only";
import {
  CallLog,
  type CallLogEntry,
  derive,
  type Figure,
  isFigure,
  type Maybe,
  missing,
  uiAmount,
} from "@long-tail/core";
import {
  type CacheEntry,
  CoinGeckoClient,
  getWalletBalances,
  jupiterOptionsFromEnv,
  toFiat,
  valueHoldings,
} from "@long-tail/core/server";
import { FRESHNESS_MS } from "../headline";
import type { HoldingRow, HoldingsResponse } from "../types";
import { BudgetExceededError, type CallBudget, upstreamBudget } from "./rate-limit";

export const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";

/** Wallet results are reused this long, so repeated reads cost no upstream calls. */
export const WALLET_CACHE_MS = 30_000;
/** A wallet is refetched on `refresh=1` at most this often; sooner refreshes get the cached result. */
export const REFRESH_COOLDOWN_MS = 15_000;
const MAX_CACHED_WALLETS = 200;
/** Hard cap on the shared call log, enforced after every append. */
const KEEP_LOG_ENTRIES = 2_000;

type WalletEntry = { at: number; pending: boolean; value: Promise<HoldingsResponse> };
const walletCache = new Map<string, WalletEntry>();
const clientCache = new Map<string, CacheEntry>();
/** Original entries of calls that cached figures still cite, kept after the shared log is trimmed. */
const citations = new Map<string, CallLogEntry>();
let shared: CoinGeckoClient | undefined;
/** Per-request budget state: set when THIS request's upstream call was refused. */
const budgetScope = new AsyncLocalStorage<{ refused: boolean }>();

/** Test hook: the shared client's call log. */
export function sharedLogForTests(): CallLog | undefined {
  return shared?.log;
}

/** Test hook: forget the shared client, its caches and the wallet cache. */
export function resetHoldingsState(): void {
  shared = undefined;
  walletCache.clear();
  clientCache.clear();
  citations.clear();
}

/**
 * One CoinGecko client per instance, so its price cache and requests-per-minute window are shared
 * by every request. A slot in `budget` is reserved before EVERY real network call, so concurrent
 * reads cannot overshoot it. Per-instance only: see rate-limit.ts.
 */
function sharedClient(
  env: Record<string, string | undefined>,
  budget: CallBudget,
  fetchImpl?: typeof fetch,
  now = Date.now(),
): CoinGeckoClient {
  if (!shared) {
    shared = CoinGeckoClient.fromEnv(env, {
      cache: clientCache,
      fetch: (input, init) => {
        try {
          budget.reserve();
        } catch (err) {
          const scope = budgetScope.getStore();
          if (scope) scope.refused = true;
          throw err;
        }
        return (fetchImpl ?? globalThis.fetch)(input, init);
      },
      // Real throttle and backoff delays are kept. A refused budget will not recover by waiting,
      // so a request whose call was refused fails fast instead of retrying.
      sleep: (ms) =>
        budgetScope.getStore()?.refused
          ? Promise.reject(new BudgetExceededError())
          : new Promise((r) => setTimeout(r, ms)),
    });
    const log = shared.log;
    const add = log.add.bind(log);
    log.add = (entry) => {
      const added = add(entry);
      trimLog(log);
      return added;
    };
  }
  // Cached figures older than the UI freshness limit are expired, so a refresh gets new data.
  for (const [k, e] of clientCache) {
    if (Date.parse(e.ref.asOf) < now - FRESHNESS_MS) clientCache.delete(k);
  }
  for (const id of citations.keys()) {
    if (!clientCache.size || ![...clientCache.values()].some((e) => e.ref.callId === id)) {
      citations.delete(id);
    }
  }
  return shared;
}

/**
 * Keeps the shared log within KEEP_LOG_ENTRIES after every append. Keeps the original entry of any
 * call a cached figure still cites, so trimming can never strip a response of its sources.
 */
function trimLog(log: CallLog): void {
  if (log.entries.length <= KEEP_LOG_ENTRIES) return;
  const cited = new Set([...clientCache.values()].map((e) => e.ref.callId));
  const drop = log.entries.length - Math.floor(KEEP_LOG_ENTRIES * 0.75);
  for (const e of log.entries.splice(0, drop)) {
    if (cited.has(e.id)) citations.set(e.id, e);
  }
}

/**
 * Production entry: cached per wallet and currency for WALLET_CACHE_MS, and refused with
 * BudgetExceededError (HTTP 429) when this instance is out of upstream calls for the minute.
 */
export async function getHoldingsCached(
  owner: string,
  currency: string,
  env: Record<string, string | undefined> = process.env,
  budget: CallBudget = upstreamBudget,
  now = Date.now(),
  opts: { refresh?: boolean; fetch?: typeof fetch } = {},
): Promise<HoldingsResponse> {
  const key = `${owner}:${currency.toUpperCase()}`;
  const hit = walletCache.get(key);
  // Identical requests share one in-flight fetch, refresh or not. A refresh inside the cooldown
  // gets the cached result, so repeated refresh=1 cannot force repeated paid fetches.
  if (hit) {
    if (hit.pending) return hit.value;
    const age = now - hit.at;
    if (age < (opts.refresh ? REFRESH_COOLDOWN_MS : WALLET_CACHE_MS)) return hit.value;
  }
  if (!budget.hasRoom(now)) throw new BudgetExceededError();
  const client = sharedClient(env, budget, opts.fetch, now);
  // A budget refusal mid-build leaves figures missing or throws a wrapped error: report it as
  // BudgetExceededError, and never serve or cache the partial result. Tracked per request.
  const scope = { refused: false };
  const value = budgetScope
    .run(scope, () => buildHoldings(owner, currency, env, opts.fetch, client))
    .then(
      (res) => {
        if (scope.refused) throw new BudgetExceededError();
        return res;
      },
      (err) => {
        throw scope.refused ? new BudgetExceededError() : err;
      },
    );
  const entry: WalletEntry = { at: now, pending: true, value };
  walletCache.set(key, entry);
  value.then(
    () => {
      entry.pending = false;
    },
    () => {
      entry.pending = false;
      if (walletCache.get(key) === entry) walletCache.delete(key);
    },
  );
  if (walletCache.size > MAX_CACHED_WALLETS) {
    const oldest = walletCache.keys().next().value;
    if (oldest !== undefined) walletCache.delete(oldest);
  }
  return value;
}

/** Values `owner`'s wallet in `currency`. Every amount carries its sources; the call log is attached. */
export async function buildHoldings(
  owner: string,
  currency: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
  sharedOverride?: CoinGeckoClient,
): Promise<HoldingsResponse> {
  const client =
    sharedOverride ?? CoinGeckoClient.fromEnv(env, fetchImpl ? { fetch: fetchImpl } : {});
  // Jupiter calls go to a per-request log; CoinGecko calls land in the client's log.
  const log = sharedOverride ? new CallLog() : client.log;
  // Balances, prices and reserves all come from CoinGecko's wallet endpoint. No fallback: if it
  // fails the request fails and the UI says holdings are unavailable.
  const { holdings, truncated } = await getWalletBalances(client, owner);
  const valued = await valueHoldings(client, holdings, {
    jupiter: jupiterOptionsFromEnv(env, {
      log,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }),
  });

  const local = async (m: Maybe<number>): Promise<Maybe<number>> =>
    isFigure(m) ? toFiat(client, m, currency) : m;

  const rows: HoldingRow[] = [];
  for (const v of valued) {
    const row: HoldingRow = {
      mint: v.mint,
      amount: v.amountUnavailable
        ? missing("no_market", v.balanceRefs ?? [], "Token decimals unavailable.")
        : uiAmount(v),
      class: v.class,
      reason: v.reason,
      value: await local(v.spotUsd),
      spendable: await spendableOf(v, local),
      exit: await local(v.exitUsd),
    };
    if (v.name) row.name = v.name;
    if (v.symbol) row.symbol = v.symbol;
    if (v.imageUrl) row.imageUrl = v.imageUrl;
    rows.push(row);
  }

  const totals = {
    all: sum(
      rows.map((r) => r.value),
      currency,
    ),
    spendable: sum(
      rows.map((r) => r.spendable),
      currency,
    ),
  };

  return {
    owner,
    currency: currency.toUpperCase(),
    asOf: new Date().toISOString(),
    rows,
    totals,
    callLog: sharedOverride ? citedEntries(client.log, log, rows, totals) : client.log.toJSON(),
    ...(truncated ? { truncated: { shown: holdings.length } } : {}),
  };
}

/** Spendable value; a failed market lookup stays visible as upstream_error instead of "no market". */
async function spendableOf(
  v: { class: string; exitUsd: Maybe<number> },
  local: (m: Maybe<number>) => Promise<Maybe<number>>,
): Promise<Maybe<number>> {
  if (v.class === "spendable") return local(v.exitUsd);
  if (!isFigure(v.exitUsd) && v.exitUsd.reason === "upstream_error") return v.exitUsd;
  return missing("no_market");
}

/** With a shared client, return only this request's own entries plus the shared calls its figures cite. */
function citedEntries(
  shared: CallLog,
  own: CallLog,
  rows: HoldingRow[],
  totals: HoldingsResponse["totals"],
): HoldingsResponse["callLog"] {
  const ids = new Set<string>();
  for (const m of [totals.all, totals.spendable, ...rows.flatMap((r) => [r.value, r.spendable])]) {
    for (const s of m.sources) ids.add(s.callId);
  }
  const out = [...own.entries];
  const have = new Set(out.map((e) => e.id));
  for (const e of shared.entries) if (ids.has(e.id) && !have.has(e.id)) out.push(e);
  for (const id of ids) {
    const kept = citations.get(id);
    if (kept && !out.includes(kept) && !shared.entries.some((e) => e.id === id)) out.push(kept);
  }
  return out;
}

function sum(items: Maybe<number>[], currency: string): Maybe<number> {
  const figures = items.filter(isFigure) as Figure<number>[];
  if (figures.length === 0) return missing("no_market", [], "Nothing with a price yet.");
  return derive(
    figures,
    figures.reduce((t, f) => t + f.value, 0),
    currency.toUpperCase(),
  );
}
