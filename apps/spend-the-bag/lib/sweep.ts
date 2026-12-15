import { USDC_MINT, WRAPPED_SOL_MINT } from "@long-tail/core";

/**
 * Dust sweep: give everything small in one go. Picks the leftover tokens to sell: sellable
 * ("spendable"), not SOL or a stablecoin people keep on purpose, and worth at most
 * SWEEP_MAX_TOKEN_USD each after slippage. Smallest first, at most MAX_SWEEP_TOKENS (one swap each,
 * and the planner quotes at most 12). Pure: no prices are invented here.
 */
export const MAX_SWEEP_TOKENS = 10;
export const SWEEP_MAX_TOKEN_USD = 25;
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const SWEEP_KEEP = new Set([USDC_MINT, USDT_MINT, WRAPPED_SOL_MINT]);

export interface SweepInput {
  mint: string;
  class: string;
  exitUsd: number;
}

export function pickSweep(inputs: SweepInput[]): SweepInput[] {
  return inputs
    .filter(
      (i) =>
        i.class === "spendable" &&
        !SWEEP_KEEP.has(i.mint) &&
        i.exitUsd > 0 &&
        i.exitUsd <= SWEEP_MAX_TOKEN_USD,
    )
    .sort((a, b) => a.exitUsd - b.exitUsd)
    .slice(0, MAX_SWEEP_TOKENS);
}

/**
 * The gift a sweep can promise: the tokens' exit value in USDC, less the planning buffer and the
 * fee (added on top of the gift), rounded down to cents and capped at the largest gift.
 */
export function sweepAmountUsdc(
  exitUsd: number,
  usdcPriceUsd: number,
  feeBps: number,
  bufferPct: number,
  maxUsdc: number,
): number {
  if (!(exitUsd > 0) || !(usdcPriceUsd > 0)) return 0;
  const usdc = exitUsd / usdcPriceUsd / (1 + bufferPct) / (1 + feeBps / 10_000);
  return Math.min(maxUsdc, Math.floor(usdc * 100) / 100);
}

/** Client hint before any quote: tokens that might be swept (the server decides). */
export function sweepHint(rows: { mint: string; class: string }[]): number {
  return rows.filter((r) => r.class === "spendable" && !SWEEP_KEEP.has(r.mint)).length;
}
