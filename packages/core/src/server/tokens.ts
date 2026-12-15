import type { CallRef } from "../figure";
import { type CoinGeckoClient, CoinGeckoError, TTL } from "./coingecko";
import { chunks } from "./prices";

export const TOKENS_MULTI_ENDPOINT = "/onchain/networks/solana/tokens/multi/{addresses}";
/** Addresses per call on the Analyst plan. */
export const TOKENS_MULTI_BATCH = 50;

export interface TokenMarket {
  address: string;
  name?: string;
  symbol?: string;
  imageUrl?: string;
  coingeckoCoinId?: string;
  /** Reserve in USD of the token's deepest pool among its top pools. */
  topPoolReserveUsd?: number;
  topPoolAddress?: string;
  ref: CallRef;
}

interface Resource {
  id: string;
  type: string;
  attributes: Record<string, unknown>;
  relationships?: { top_pools?: { data: { id: string }[] } };
}

interface TokensMultiResponse {
  data: Resource[];
  included?: Resource[];
}

/**
 * Market data and top pools for many mints (`tokens/multi?include=top_pools`), 50 per call.
 * Mints CoinGecko does not know are absent from the result. A failed batch is skipped and its
 * mints are absent too and, when `failures` is given, recorded there with the error message so
 * callers can tell "data unavailable" from "no market exists". Pools whose reserve is null, blank
 * or not a number are ignored (an unknown reserve is never 0).
 */
export async function getTokenMarkets(
  client: CoinGeckoClient,
  mints: string[],
  failures?: Map<string, string>,
): Promise<Map<string, TokenMarket>> {
  const out = new Map<string, TokenMarket>();
  for (const batch of chunks([...new Set(mints)], TOKENS_MULTI_BATCH)) {
    let res: { data: TokensMultiResponse; ref: CallRef };
    try {
      res = await client.get<TokensMultiResponse>(
        TOKENS_MULTI_ENDPOINT,
        { addresses: batch.join(",") },
        { include: "top_pools" },
        TTL.pools,
      );
    } catch (err) {
      if (err instanceof CoinGeckoError) {
        for (const m of batch) failures?.set(m, err.message);
        continue;
      }
      throw err;
    }
    if (!validEnvelope(res.data)) {
      for (const m of batch) failures?.set(m, "CoinGecko returned a malformed tokens response.");
      continue;
    }
    const pools = new Map((res.data.included ?? []).map((p) => [p.id, p]));
    for (const token of res.data.data) {
      const a = token.attributes;
      const address = str(a.address);
      if (!address) continue;
      let best: { reserve: number; address: string } | undefined;
      for (const { id } of token.relationships?.top_pools?.data ?? []) {
        const pool = pools.get(id);
        const reserve = parseReserve(pool?.attributes.reserve_in_usd);
        if (pool && reserve !== undefined && (!best || reserve > best.reserve)) {
          best = { reserve, address: str(pool.attributes.address) ?? id };
        }
      }
      const market: TokenMarket = { address, ref: res.ref };
      assign(market, "name", str(a.name));
      assign(market, "symbol", str(a.symbol));
      assign(market, "imageUrl", str(a.image_url));
      assign(market, "coingeckoCoinId", str(a.coingecko_coin_id));
      if (best) {
        market.topPoolReserveUsd = best.reserve;
        market.topPoolAddress = best.address;
      }
      // Exact match first; a case-folded match only when it is unambiguous (addresses are
      // case-sensitive, so two requested mints may differ only by case).
      const folded = batch.filter((m) => m.toLowerCase() === address.toLowerCase());
      const key = batch.includes(address) ? address : folded.length === 1 ? folded[0] : undefined;
      if (key !== undefined) out.set(key, market);
    }
  }
  return out;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Checks the parts of the response the parser relies on; anything else fails the batch. */
function validEnvelope(body: unknown): body is TokensMultiResponse {
  if (!isObject(body) || !Array.isArray(body.data)) return false;
  if (body.included !== undefined && !Array.isArray(body.included)) return false;
  if (!body.data.every((t) => isObject(t) && isObject(t.attributes))) return false;
  if (!(body.included ?? []).every((p: unknown) => isObject(p) && isObject(p.attributes))) {
    return false;
  }
  return body.data.every((t: Record<string, unknown>) => {
    const rel = t.relationships;
    if (rel === undefined) return true;
    if (!isObject(rel)) return false;
    const top = rel.top_pools;
    if (top === undefined) return true;
    return (
      isObject(top) &&
      Array.isArray(top.data) &&
      top.data.every((p: unknown) => isObject(p) && typeof p.id === "string")
    );
  });
}

function parseReserve(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === "string" && v.trim() === "") return undefined;
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" && !v.startsWith("missing.png") ? v : undefined;
}

function assign<K extends keyof TokenMarket>(m: TokenMarket, k: K, v: TokenMarket[K] | undefined) {
  if (v !== undefined) m[k] = v;
}
