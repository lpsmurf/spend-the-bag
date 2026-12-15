import { type CallRef, isFigure, type Maybe } from "./figure";

/** spend-the-bag labels: "Can spend", "Hard to sell", "Too small to spend", "No market found". */
export type HoldingClass = "spendable" | "thin" | "dust" | "not_tradeable";

export interface Holding {
  mint: string;
  /** Raw integer amount as a string (base units). */
  rawAmount: string;
  decimals: number;
  /** True when the source gave no usable decimals: `rawAmount` cannot be shown as a token amount. */
  amountUnavailable?: boolean;
  /** Known from Solana RPC; the CoinGecko wallet endpoint does not say. */
  program?: "spl-token" | "token-2022";
  /** Calls that returned this balance, so the balance's age is visible. */
  balanceRefs?: CallRef[];
  name?: string;
  symbol?: string;
  /** Price already read with the balance (CoinGecko wallet endpoint); valuation skips its own lookup. */
  priceUsd?: Maybe<number>;
  /** Pool reserve already read with the balance; valuation skips its own pool lookup when a figure. */
  reserveUsd?: Maybe<number>;
}

export interface ValuedHolding extends Holding {
  name?: string;
  symbol?: string;
  imageUrl?: string;
  spotUsd: Maybe<number>;
  /** Reserve in USD of the token's top pool. */
  liquidityUsd: Maybe<number>;
  exitUsd: Maybe<number>;
  class: HoldingClass;
  /** One plain-language line, for the UI. */
  reason: string;
}

export interface ValuationOptions {
  /** Below this spot value a holding is dust. Default 0.50 USD. */
  dustUsd?: number;
  /** Exit value below this share of spot makes a holding "thin". Default 0.98 (lose more than 2%). */
  thinRatio?: number;
  /** Pool fee in basis points used by the estimate. Default 30. */
  feeBps?: number;
  /** Use a Jupiter ExactIn quote for the exit value (server only). */
  withQuote?: boolean;
}

export const VALUATION_DEFAULTS = { dustUsd: 0.5, thinRatio: 0.98, feeBps: 30 } as const;

/**
 * Constant-product estimate of what selling `spotUsd` worth of a token into a pool with
 * `reserveUsd` total reserve returns, in USD. Assumes a 50/50 pool. Pure; no network.
 */
export function estimateExitUsd(
  spotUsd: number,
  reserveUsd: number,
  feeBps: number = VALUATION_DEFAULTS.feeBps,
): number {
  if (spotUsd <= 0 || reserveUsd <= 0) return 0;
  const side = reserveUsd / 2;
  const inAfterFee = spotUsd * (1 - feeBps / 10_000);
  return (side * inAfterFee) / (side + inAfterFee);
}

export function classify(
  spotUsd: number | undefined,
  exitUsd: number | undefined,
  opts: ValuationOptions = {},
  exit?: Maybe<number>,
): { class: HoldingClass; reason: string } {
  const dust = opts.dustUsd ?? VALUATION_DEFAULTS.dustUsd;
  const thin = opts.thinRatio ?? VALUATION_DEFAULTS.thinRatio;
  if (exit && !isFigure(exit) && exit.reason === "upstream_error") {
    return { class: "not_tradeable", reason: "Market data is unavailable right now. Try again." };
  }
  if (
    spotUsd === undefined ||
    exitUsd === undefined ||
    !Number.isFinite(spotUsd) ||
    !Number.isFinite(exitUsd)
  ) {
    return { class: "not_tradeable", reason: "No market was found for this token." };
  }
  if (spotUsd < dust) {
    return {
      class: "dust",
      reason: "Too small to sell alone: worth less than network costs.",
    };
  }
  if (exitUsd < spotUsd * thin) {
    return {
      class: "thin",
      reason: "Hard to sell: little trading, so selling it all would lower the price.",
    };
  }
  return { class: "spendable", reason: "Can spend: enough trading to sell it near its price." };
}
