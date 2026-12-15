import { figure, type Maybe, missing } from "../figure";
import { type CoinGeckoClient, CoinGeckoError, TTL } from "./coingecko";

export const TOKEN_PRICE_ENDPOINT = "/onchain/simple/networks/solana/token_price/{addresses}";
/** Addresses per call on the Analyst plan. */
export const TOKEN_PRICE_BATCH = 100;
/** Fallback for mints the on-chain endpoint returns null for (it does at times, even for USDC). */
export const SIMPLE_TOKEN_PRICE_ENDPOINT = "/simple/token_price/solana";

interface TokenPriceResponse {
  data: { attributes: { token_prices: Record<string, unknown> } };
}

/**
 * USD price per mint, one call per 100 mints, one figure per mint. A mint without a price is
 * `missing("no_price")`; a failed call makes its batch `missing("upstream_error")`. Never zero.
 */
export async function getTokenPrices(
  client: CoinGeckoClient,
  mints: string[],
): Promise<Map<string, Maybe<number>>> {
  const unique = [...new Set(mints)];
  const out = new Map<string, Maybe<number>>();
  for (const batch of chunks(unique, TOKEN_PRICE_BATCH)) {
    try {
      const { data, ref } = await client.get<TokenPriceResponse>(
        TOKEN_PRICE_ENDPOINT,
        { addresses: batch.join(",") },
        {},
        TTL.price,
      );
      const tokenPrices = tokenPricesOf(data);
      if (!tokenPrices) {
        for (const mint of batch) {
          out.set(
            mint,
            missing("upstream_error", [ref], "CoinGecko returned a malformed price response."),
          );
        }
        continue;
      }
      const prices = lookup(tokenPrices, batch);
      for (const mint of batch) {
        const raw = prices(mint);
        const value = priceValue(raw);
        if (value === "malformed") {
          out.set(
            mint,
            missing("upstream_error", [ref], "CoinGecko returned a malformed price value."),
          );
          continue;
        }
        out.set(
          mint,
          value !== undefined && value > 0
            ? figure(value, "USD", [ref])
            : missing("no_price", [ref], "CoinGecko has no price for this token."),
        );
      }
    } catch (err) {
      if (!(err instanceof CoinGeckoError)) throw err;
      for (const mint of batch) out.set(mint, missing("upstream_error", [], err.message));
    }
  }
  await fillFromSimple(client, out);
  return out;
}

/** Second CoinGecko source for mints still without a price; a miss leaves the first answer as is. */
async function fillFromSimple(client: CoinGeckoClient, out: Map<string, Maybe<number>>) {
  const gaps = [...out].filter(([, v]) => v.kind !== "figure").map(([m]) => m);
  for (const batch of chunks(gaps, TOKEN_PRICE_BATCH)) {
    try {
      const { data, ref } = await client.get<Record<string, { usd?: unknown }>>(
        SIMPLE_TOKEN_PRICE_ENDPOINT,
        {},
        { contract_addresses: batch.join(","), vs_currencies: "usd" },
        TTL.price,
      );
      if (typeof data !== "object" || data === null) continue;
      const prices = lookup(data, batch);
      for (const mint of batch) {
        const value = priceValue(prices(mint)?.usd);
        if (typeof value === "number" && value > 0) out.set(mint, figure(value, "USD", [ref]));
      }
    } catch (err) {
      if (!(err instanceof CoinGeckoError)) throw err;
    }
  }
}

/**
 * A price as a finite number. Absent (null, undefined, empty string) is undefined; anything that
 * is not a finite number or a numeric string (booleans, arrays, objects, "abc", "NaN") is malformed.
 */
function priceValue(raw: unknown): number | undefined | "malformed" {
  if (raw === null || raw === undefined || raw === "") return undefined;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : "malformed";
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : "malformed";
  }
  return "malformed";
}

/** The `token_prices` object, or undefined when the response envelope is not the expected shape. */
function tokenPricesOf(data: unknown): Record<string, unknown> | undefined {
  const prices = (data as TokenPriceResponse | null | undefined)?.data?.attributes?.token_prices;
  return typeof prices === "object" && prices !== null && !Array.isArray(prices)
    ? prices
    : undefined;
}

/**
 * Exact key first. The API may lowercase addresses, so a lowercase key is used only when exactly
 * one requested mint lowercases to it; Solana addresses are case-sensitive.
 */
function lookup<T>(map: Record<string, T>, requested: string[]): (key: string) => T | undefined {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return (key) => {
    if (key in map) return map[key];
    const l = key.toLowerCase();
    const rivals = requested.filter((m) => m.toLowerCase() === l && m !== key);
    return rivals.length === 0 ? lower.get(l) : undefined;
  };
}

export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
