import { PublicKey } from "@solana/web3.js";

/**
 * The app's service fee. Read from server env only:
 * - `FEE_WALLET`: public address that receives the fee in USDC. Unset or invalid means no fee.
 * - `GIFT_FEE_BPS` / `DONATION_FEE_BPS`: fee in basis points, default 500 (5%) for gifts and
 *   150 (1.5%) for donations, capped at `MAX_FEE_BPS`. A negative, fractional or non-numeric
 *   value is rejected: that fee is then 0, never more than the operator meant.
 *
 * All amounts are integers in USDC base units (6 decimals); the fee rounds down. For a donation
 * the fee is added on top: the charity always receives the full amount the user chose.
 */

export const MAX_FEE_BPS = 500;
export const DEFAULT_GIFT_FEE_BPS = 500;
export const DEFAULT_DONATION_FEE_BPS = 150;

export interface FeeConfig {
  /** Null when no valid fee wallet is set: every fee is then 0. */
  wallet: string | null;
  giftBps: number;
  donationBps: number;
}

type Env = Record<string, string | undefined>;

/** A Solana public key (any 32-byte key, on or off curve), or null. */
export function publicKeyOrNull(s: string | undefined): string | null {
  const v = s?.trim();
  if (!v || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return null;
  try {
    return new PublicKey(v).toBase58() === v ? v : null;
  } catch {
    return null;
  }
}

/** Basis points from env: unset is `def`; above the cap is capped; anything not a whole number is 0. */
export function parseBps(s: string | undefined, def: number): number {
  if (s === undefined || s.trim() === "") return def;
  if (!/^\d+$/.test(s.trim())) return 0;
  const n = Number(s.trim());
  if (!Number.isSafeInteger(n)) return MAX_FEE_BPS;
  return Math.min(n, MAX_FEE_BPS);
}

export function feeConfigFromEnv(env: Env): FeeConfig {
  return {
    wallet: publicKeyOrNull(env.FEE_WALLET),
    giftBps: parseBps(env.GIFT_FEE_BPS, DEFAULT_GIFT_FEE_BPS),
    donationBps: parseBps(env.DONATION_FEE_BPS, DEFAULT_DONATION_FEE_BPS),
  };
}

/** Fee on `amount` (USDC base units), rounded down. Zero when `bps` is not in 0..MAX_FEE_BPS. */
export function feeFor(amount: bigint, bps: number): bigint {
  if (amount <= 0n || !Number.isInteger(bps) || bps <= 0 || bps > MAX_FEE_BPS) return 0n;
  return (amount * BigInt(bps)) / 10_000n;
}

export interface FeeQuote {
  /** Basis points applied; 0 when there is no fee. */
  bps: number;
  /** Fee in USDC base units. */
  fee: bigint;
  /** Fee wallet, or null when no fee is charged. */
  wallet: string | null;
}

export function quoteFee(cfg: FeeConfig, kind: "gift" | "give", amount: bigint): FeeQuote {
  const bps = cfg.wallet ? (kind === "gift" ? cfg.giftBps : cfg.donationBps) : 0;
  const fee = cfg.wallet ? feeFor(amount, bps) : 0n;
  return fee > 0n ? { bps, fee, wallet: cfg.wallet } : { bps: 0, fee: 0n, wallet: null };
}

/** A donation split: the charity gets exactly `amount`; the fee comes on top. */
export function donationSplit(cfg: FeeConfig, amount: bigint) {
  const f = quoteFee(cfg, "give", amount);
  return { charity: amount, fee: f.fee, total: amount + f.fee, bps: f.bps, feeWallet: f.wallet };
}

/** What the plan and quote show as the fee line. */
export interface FeeView {
  bps: number;
  /** The fee's value in USDC, for display and coverage math; the transaction uses base units. */
  usdc: number;
  wallet: string | null;
  /** Set when the fee leaves the wallet as SOL, not USDC (SOL-only charities). */
  paidIn?: "SOL";
}

export const feeView = (f: FeeQuote): FeeView => ({
  bps: f.bps,
  usdc: Number(f.fee) / 1e6,
  wallet: f.wallet,
});

/** The fee line in plain words. */
export function feeLine(f: FeeView): string {
  if (!f.wallet || f.usdc === 0) return "Service fee: none.";
  const pct = `(${(f.bps / 100).toFixed(2).replace(/\.?0+$/, "")}%)`;
  return f.paidIn === "SOL"
    ? `Service fee: ${f.usdc.toFixed(2)} USDC ${pct}, paid in SOL.`
    : `Service fee: ${f.usdc.toFixed(2)} USDC ${pct}.`;
}

/** USDC as base units, from a decimal string or number with at most 6 decimals. */
export function toBaseUnits(usdc: number): bigint {
  if (!Number.isFinite(usdc) || usdc < 0) throw new Error("Bad USDC amount.");
  return BigInt(Math.round(usdc * 1e6));
}
