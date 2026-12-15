import {
  derive,
  type Figure,
  figure,
  isFigure,
  type Maybe,
  missing,
  withFreshness,
} from "../figure";
import { uiAmount } from "../solana/holdings";
import { USDC_MINT } from "../solana/types";
import {
  classify,
  estimateExitUsd,
  type Holding,
  VALUATION_DEFAULTS,
  type ValuationOptions,
  type ValuedHolding,
} from "../valuation";
import type { CoinGeckoClient } from "./coingecko";
import { JupiterHttpError, type JupiterOptions, jupiterQuote } from "./jupiter";
import { getTokenPrices } from "./prices";
import { getTokenMarkets } from "./tokens";

export interface ValueHoldingsOptions extends ValuationOptions {
  jupiter?: JupiterOptions;
  /** Slippage for exit quotes, basis points. Default 100. */
  slippageBps?: number;
  /** A balance read older than this makes the derived figures stale. Default 60 s. */
  balanceMaxAgeMs?: number;
  /** Clock for the staleness check. Default now. */
  now?: Date;
}

/** Same as the pools TTL: a balance older than this is stale. */
export const BALANCE_MAX_AGE_MS = 60_000;

/** One holding; see `valueHoldings`. */
export async function valueHolding(
  client: CoinGeckoClient,
  holding: Holding,
  opts: ValueHoldingsOptions = {},
): Promise<ValuedHolding> {
  const [valued] = await valueHoldings(client, [holding], opts);
  if (!valued) throw new Error("valueHoldings returned no result");
  return valued;
}

/**
 * Values a wallet: one batched price call (skipped for holdings that carry their price), one batched `tokens/multi` call (top pools) for the
 * holdings above the dust limit, and optionally one Jupiter quote per non-dust holding.
 * Sorted by exit value, highest first.
 */
export async function valueHoldings(
  client: CoinGeckoClient,
  holdings: Holding[],
  opts: ValueHoldingsOptions = {},
): Promise<ValuedHolding[]> {
  const dust = opts.dustUsd ?? VALUATION_DEFAULTS.dustUsd;
  // Holdings read from the wallet endpoint may carry a price Figure; look up every other one
  // (a Missing price there is not an answer), except where the amount itself is unknown.
  const mints = holdings.filter((h) => !hasPrice(h) && !h.amountUnavailable).map((h) => h.mint);
  const heldPrice = holdings.find((h) => h.mint === USDC_MINT)?.priceUsd;
  const heldUsdc = heldPrice && isFigure(heldPrice) ? heldPrice : undefined;
  // With quotes, the USDC price grounds the conversion of quoted USDC into USD.
  const prices = await getTokenPrices(
    client,
    opts.withQuote && heldUsdc === undefined ? [...mints, USDC_MINT] : mints,
  );
  const usdcPrice = heldUsdc ?? prices.get(USDC_MINT);

  // Per holding, not per mint: two holdings of one mint (for example two token accounts) must
  // each be valued on their own amount.
  const spot: Maybe<number>[] = [];
  for (const h of holdings) {
    const price = hasPrice(h)
      ? (h.priceUsd as Figure<number>)
      : h.amountUnavailable
        ? (h.priceUsd ?? missing("no_price"))
        : (prices.get(h.mint) ?? h.priceUsd ?? missing("no_price"));
    // The balance's RPC call is a source too, so an old balance shows up in asOf and staleness.
    const inputs: Figure<unknown>[] = [price as Figure<number>];
    if (h.balanceRefs?.length) {
      const balance = figure(uiAmount(h), "token", h.balanceRefs);
      inputs.push(
        withFreshness(balance, opts.now ?? new Date(), opts.balanceMaxAgeMs ?? BALANCE_MAX_AGE_MS),
      );
    }
    spot.push(isFigure(price) ? derive(inputs, price.value * uiAmount(h), "USD") : price);
  }

  const aboveDust = holdings.filter((h, i) => {
    const s = spot[i];
    return s && isFigure(s) && s.value >= dust && !(h.reserveUsd && isFigure(h.reserveUsd));
  });
  const failures = new Map<string, string>();
  const markets = await getTokenMarkets(
    client,
    aboveDust.map((h) => h.mint),
    failures,
  );

  const out: ValuedHolding[] = [];
  for (const [i, h] of holdings.entries()) {
    const s = spot[i] ?? missing("no_price");
    const market = markets.get(h.mint);
    let liquidity: Maybe<number> = missing("no_market");
    const failure = failures.get(h.mint);

    if (h.reserveUsd && isFigure(h.reserveUsd)) {
      liquidity = h.reserveUsd;
    } else if (market?.topPoolReserveUsd !== undefined) {
      liquidity = figure(market.topPoolReserveUsd, "USD", [market.ref]);
    } else if (failure !== undefined) {
      liquidity = missing("upstream_error", [], failure);
    } else if (market) {
      liquidity = missing("no_market", [market.ref], "CoinGecko returned no pool reserve.");
    }
    // Unknown stays unknown: the exit value inherits why liquidity or the price is missing.
    let exit: Maybe<number> = isFigure(s) ? liquidity : s;
    if (isFigure(s) && s.value < dust) {
      exit = s;
    } else if (isFigure(s) && h.mint === USDC_MINT) {
      exit = s;
    } else if (isFigure(s) && opts.withQuote) {
      exit = await quoteExit(client, h, s, usdcPrice, opts);
    } else if (isFigure(s) && isFigure(liquidity)) {
      exit = derive(
        [s, liquidity],
        estimateExitUsd(s.value, liquidity.value, opts.feeBps ?? VALUATION_DEFAULTS.feeBps),
        "USD",
      );
    }

    const verdict = classify(
      isFigure(s) ? s.value : undefined,
      isFigure(exit) ? exit.value : undefined,
      opts,
      exit,
    );
    const valued: ValuedHolding = {
      ...h,
      spotUsd: s,
      liquidityUsd: liquidity,
      exitUsd: exit,
      class: verdict.class,
      reason: verdict.reason,
    };
    if (!valued.name && market?.name) valued.name = market.name;
    if (!valued.symbol && market?.symbol) valued.symbol = market.symbol;
    if (market?.imageUrl) valued.imageUrl = market.imageUrl;
    out.push(valued);
  }
  return out.sort((a, b) => num(b.exitUsd) - num(a.exitUsd) || num(b.spotUsd) - num(a.spotUsd));
}

async function quoteExit(
  client: CoinGeckoClient,
  h: Holding,
  spot: Figure<number>,
  usdcPrice: Maybe<number> | undefined,
  opts: ValueHoldingsOptions,
): Promise<Maybe<number>> {
  if (!usdcPrice) return missing("no_price", [], "No USDC price.");
  // Keep the real reason (for example upstream_error) instead of claiming no market exists.
  if (!isFigure(usdcPrice)) return usdcPrice;
  try {
    const q = await jupiterQuote(
      {
        inputMint: h.mint,
        outputMint: USDC_MINT,
        amount: h.rawAmount,
        mode: "ExactIn",
        slippageBps: opts.slippageBps ?? 100,
      },
      { log: client.log, ...opts.jupiter },
    );
    // USDC has 6 decimals; the quote is the executable amount, priced via CoinGecko's USDC price.
    return derive(
      [spot, q.outAmount, usdcPrice],
      (Number(q.outAmount.value) / 1e6) * usdcPrice.value,
      "USD",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Only Jupiter's explicit no-route answer means "no market"; outages (429, 5xx, network
    // errors, timeouts, bad JSON) say nothing about whether the holding is tradable.
    if (err instanceof JupiterHttpError && err.isNoRoute) return missing("no_market", [], message);
    return missing("upstream_error", [], message);
  }
}

function hasPrice(h: Holding): boolean {
  return h.priceUsd !== undefined && isFigure(h.priceUsd);
}

function num(m: Maybe<number>): number {
  return isFigure(m) ? m.value : -1;
}
