import "server-only";
import {
  CallLog,
  type CallLogEntry,
  type CallRef,
  type Figure,
  figure,
  rpc,
} from "@long-tail/core";
import { CoinGeckoClient, TTL } from "@long-tail/core/server";
import { CHARITIES } from "../charities";
import {
  type GiftOrderCheck,
  type GiftOrderClaim,
  type LedgerEntry,
  merchantFromEnv,
  type OrderSource,
  type Rpc,
  rebuildLedger,
} from "../ledger";
import { CryptorefillsMcpClient, type OrderPayment, usdcUnits } from "./cryptorefills-mcp";
import { giftReceiptKey, unsealOrderToken } from "./gift-seal";
import { referenceFromEnv } from "./give";
import { DEFAULT_RPC_URL } from "./holdings";

/**
 * "Your DUST points": the ledger (lib/ledger.ts) for one wallet, read from chain through our own
 * RPC, so the RPC URL stays on the server. Final transactions never change, so each one is scored
 * once per server instance.
 */

type Env = Record<string, string | undefined>;

export interface PointsResponse {
  /** False when no `APP_REFERENCE` is configured: nothing is recorded, so there is nothing to read. */
  enabled: boolean;
  owner: string;
  points: Figure<number> | null;
  entries: LedgerEntry[];
  /** False when the scan stopped at its page cap: older activity may be missing. */
  complete: boolean;
  callLog: CallLogEntry[];
}

const cache = new Map<string, LedgerEntry | null>();
const MAX_CACHE = 20_000;

/** A provider order in a final state: paid (with its USDC amount, if given) or never to be paid. */
export type FinalOrder =
  { paid: true; usdcBase?: bigint; walletAddress?: string; source: OrderSource } | { paid: false };

const orders = new Map<string, FinalOrder>();
const ORDER_ID = /^[A-Za-z0-9_-]{1,80}$/;
const ORDER_TOKEN = /^[A-Za-z0-9._~+/=-]{8,512}$/;

/** Final state of an order status, or null while it can still change (or the answer is unclear). */
export function finalOrder(p: OrderPayment, source: OrderSource): FinalOrder | null {
  if ((p.coin && p.coin !== "USDC") || (p.network && p.network.toLowerCase() !== "solana"))
    return { paid: false };
  if (p.payment_state === "PaymentReceived" || p.order_state === "Done") {
    const usdcBase = p.coin_amount !== undefined ? usdcUnits(p.coin_amount) : undefined;
    if (usdcBase === null) return { paid: false };
    return {
      paid: true,
      ...(usdcBase !== undefined ? { usdcBase } : {}),
      ...(p.wallet_address ? { walletAddress: p.wallet_address } : {}),
      source,
    };
  }
  if (
    p.payment_state === "Expired" ||
    ["Expired", "Canceled", "Cancelled"].includes(p.order_state ?? "")
  )
    return { paid: false };
  return null;
}

/**
 * The ledger's check of a `gift2` receipt: unseal the order token (bound to this wallet, order and
 * payment), ask Cryptorefills `getOrderStatus`, and accept only a paid USDC-on-Solana order whose
 * payment address (when the provider gives it) received the payment's USDC. Final answers are kept
 * per order id; anything else throws, so the ledger retries it on a later read.
 */
export function giftOrderVerifier(
  key: Buffer,
  client: CryptorefillsMcpClient,
  known: Map<string, FinalOrder> = orders,
): (o: GiftOrderClaim) => Promise<GiftOrderCheck | null> {
  return async (o) => {
    if (!ORDER_ID.test(o.orderId)) return null;
    const token = unsealOrderToken(key, o.sealed, o);
    if (!token || !ORDER_TOKEN.test(token)) return null;
    let order = known.get(o.orderId);
    if (!order) {
      const d = await client.statusDetail(o.orderId, token);
      const entry = client.log.toJSON().find((e) => e.id === d.callId);
      const fin = entry ? finalOrder(d.payment, CallLog.ref(entry)) : null;
      if (!fin) throw new Error("The order is not settled yet.");
      if (known.size > MAX_CACHE) known.clear();
      known.set(o.orderId, fin);
      order = fin;
    }
    if (!order.paid) return null;
    if (order.walletAddress && !o.destinations.includes(order.walletAddress)) return null;
    // Without the provider's amount, the payment itself: its message (bound by the seal) is the
    // exact transfer quoteOrder built for this order.
    return { usdcBase: order.usdcBase ?? o.paid, source: order.source };
  };
}

export async function readPoints(
  owner: string,
  env: Env = process.env,
  f?: typeof fetch,
): Promise<PointsResponse> {
  const reference = referenceFromEnv(env);
  if (!reference)
    return { enabled: false, owner, points: null, entries: [], complete: true, callLog: [] };
  const log = new CallLog();
  const opts = {
    rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC_URL,
    log,
    ...(f ? { fetch: f } : {}),
  };
  const call: Rpc = async <T>(method: string, params: unknown[]) =>
    (await rpc<T>(method, params, opts)).result;
  // SOL-only charity donations score at the SOL price of their own day, so a restart or cache
  // clear cannot reprice a finalized donation. One history call per donation date, memoized.
  const cg = CoinGeckoClient.fromEnv(env, f ? { fetch: f } : {});
  const solHistory = new Map<string, number | undefined>();
  const solUsdAt = async (blockTime: number) => {
    const date = new Date(blockTime * 1000)
      .toISOString()
      .slice(0, 10)
      .split("-")
      .reverse()
      .join("-");
    if (!solHistory.has(date)) {
      try {
        const { data } = await cg.get<{ market_data?: { current_price?: { usd?: unknown } } }>(
          "/coins/solana/history",
          {},
          { date },
          TTL.history,
        );
        const usd = data?.market_data?.current_price?.usd;
        solHistory.set(date, typeof usd === "number" && usd > 0 ? usd : undefined);
      } catch {
        solHistory.set(date, undefined);
      }
    }
    return solHistory.get(date);
  };
  if (cache.size > MAX_CACHE) cache.clear();
  const key = giftReceiptKey(env);
  const ledger = await rebuildLedger({
    reference,
    charities: CHARITIES,
    merchant: merchantFromEnv(env),
    ...(key
      ? {
          verifyGiftOrder: giftOrderVerifier(
            key,
            new CryptorefillsMcpClient({ log, ...(f ? { fetch: f } : {}) }),
          ),
        }
      : {}),
    rpc: call,
    wallet: owner,
    solUsd: solUsdAt,
    maxPages: 5,
    cache,
  });
  const scan = log
    .toJSON()
    .filter((e) => e.endpoint === "getSignaturesForAddress" && !e.error)
    .at(-1);
  const total = ledger.entries.reduce((t, e) => t + e.points, 0);
  return {
    enabled: true,
    owner,
    points: scan
      ? figure(total, "points", [
          CallLog.ref(scan),
          ...ledger.entries.flatMap((e) => (e.orderSource ? [e.orderSource as CallRef] : [])),
        ])
      : null,
    entries: ledger.entries,
    complete: ledger.complete,
    callLog: log.toJSON(),
  };
}
