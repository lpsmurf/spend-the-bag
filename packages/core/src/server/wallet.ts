import { isAddress } from "@solana/kit";
import { type CallRef, figure, type Maybe, missing } from "../figure";
import { WRAPPED_SOL_MINT } from "../solana/types";
import type { Holding } from "../valuation";
import { type CoinGeckoClient, CoinGeckoError, TTL } from "./coingecko";

export const WALLET_BALANCES_ENDPOINT = "/onchain/wallets/{address}/balances";
export const WALLET_BALANCES_PER_PAGE = 100;
/** Pages read per wallet; 10 × 100 covers any wallet this app can show. */
export const WALLET_BALANCES_MAX_PAGES = 10;

export class InvalidAddressError extends Error {
  constructor() {
    super("That is not a Solana address.");
    this.name = "InvalidAddressError";
  }
}

interface WalletBalance {
  network?: string;
  address?: string | null;
  token_type?: string;
  name?: string | null;
  symbol?: string | null;
  decimals?: string | number | null;
  balance_raw?: string | null;
  price_usd?: string | null;
  total_reserve_in_usd?: string | null;
}

interface WalletBalancesResponse {
  data?: { attributes?: { balances?: WalletBalance[] } };
}

export interface WalletBalances {
  holdings: Holding[];
  /** True when the page cap was reached with more pages possibly left. */
  truncated: boolean;
}

/**
 * Every SPL and native SOL balance of `address` with its price and top-pool reserve, read from
 * CoinGecko's wallet endpoint (paginated, one logged call per page). The address is checked before
 * any request. Native SOL is reported as wrapped SOL. A null price or reserve is
 * `missing("no_price")` / `missing("no_market")`, never 0. Amounts are `balance_raw` as a bigint
 * string and `decimals`, never a float. Throws CoinGeckoError when CoinGecko fails.
 */
export async function getWalletBalances(
  client: CoinGeckoClient,
  address: string,
): Promise<WalletBalances> {
  if (!isAddress(address)) throw new InvalidAddressError();
  const byMint = new Map<string, Holding>();
  let truncated = false;
  for (let page = 1; page <= WALLET_BALANCES_MAX_PAGES; page++) {
    const { data, ref } = await client.get<WalletBalancesResponse>(
      WALLET_BALANCES_ENDPOINT,
      { address },
      {
        networks: "solana",
        sort: "value_usd_desc",
        per_page: WALLET_BALANCES_PER_PAGE,
        page,
      },
      TTL.price,
    );
    const rows = data.data?.attributes?.balances;
    if (!Array.isArray(rows))
      throw new CoinGeckoError(0, WALLET_BALANCES_ENDPOINT, "Unexpected wallet response.");
    for (const b of rows) {
      const mint = b.token_type === "native" ? WRAPPED_SOL_MINT : b.address;
      // Missing or malformed decimals are never read as 0: the amount would be off by 10^n.
      const decimals = parseDecimals(b.decimals);
      if (!mint || !/^\d+$/.test(b.balance_raw ?? "")) continue;
      const raw = BigInt(b.balance_raw as string);
      if (raw === 0n) continue;
      const prev = byMint.get(mint);
      if (prev) {
        // Native and wrapped SOL share a mint: add them together.
        prev.rawAmount = (BigInt(prev.rawAmount) + raw).toString();
        if (decimals === undefined && !prev.amountUnavailable) markUnavailable(prev, ref);
        if (!prev.balanceRefs?.some((r) => r.callId === ref.callId)) prev.balanceRefs?.push(ref);
        continue;
      }
      const holding: Holding = {
        mint,
        rawAmount: raw.toString(),
        decimals: decimals ?? 0,
        balanceRefs: [ref],
        priceUsd: positive(b.price_usd, "no_price", "CoinGecko has no price for this token.", ref),
        reserveUsd: positive(
          b.total_reserve_in_usd,
          "no_market",
          "CoinGecko returned no pool reserve.",
          ref,
        ),
      };
      if (decimals === undefined) markUnavailable(holding, ref);
      if (b.name) holding.name = b.name;
      if (b.symbol) holding.symbol = b.symbol;
      byMint.set(mint, holding);
    }
    if (rows.length < WALLET_BALANCES_PER_PAGE) break;
    if (page === WALLET_BALANCES_MAX_PAGES) truncated = true;
  }
  return { holdings: [...byMint.values()], truncated };
}

function positive(
  raw: string | null | undefined,
  reason: "no_price" | "no_market",
  detail: string,
  ref: CallRef,
): Maybe<number> {
  const value = raw === null || raw === undefined || raw === "" ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value > 0
    ? figure(value, "USD", [ref])
    : missing(reason, [ref], detail);
}

const MAX_DECIMALS = 255;

/**
 * An integer from 0 to 255 from a number or an all-digit string; anything else is unknown.
 * Above 255, 10^n overflows to Infinity and the holding would show as 0.
 */
function parseDecimals(raw: string | number | null | undefined): number | undefined {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d{1,3}$/.test(raw.trim())
        ? Number(raw.trim())
        : Number.NaN;
  return Number.isInteger(n) && n >= 0 && n <= MAX_DECIMALS ? n : undefined;
}

/** Amount and value become Missing: the balance cannot be shown or priced without decimals. */
function markUnavailable(h: Holding, ref: CallRef): void {
  h.amountUnavailable = true;
  h.priceUsd = missing(
    "no_price",
    [ref],
    "CoinGecko gave no token decimals, so the amount is unknown.",
  );
}
