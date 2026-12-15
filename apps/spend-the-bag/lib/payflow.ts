import { isExpired } from "./plan";
import { holds, type WalletLock } from "./walletlock";

/**
 * Pay-flow bookkeeping (spec 001 US3), browser-safe and pure so it can be tested. What the user has
 * already done (swaps sent, a payment signed and handed over) is kept, and decides where a retry
 * resumes: confirmed swaps are never sold again, and a payment whose outcome is unknown is settled
 * before any new payment can be made.
 */

/**
 * A wallet-signed payment for a provider order. Same bytes can execute at most once on chain; the
 * wallet's own signature is the transaction id.
 */
export interface PaymentAttempt {
  owner: string;
  orderId: string;
  /** The buyer's own order token, for status lookups. Kept in this browser only. */
  orderToken: string;
  signedTx: string;
  amountUsdc: number;
  swapSigs: string[];
  /** Client time just before the payment was quoted. */
  signedAt?: number;
  /** Set once the payment is known to have landed; kept until the order is retrieved or resolved. */
  paidSig?: string;
  /** Wallet-signed fee and receipt transaction, sent only once the payment confirmed. */
  receiptTx?: string;
  receiptSig?: string;
}

/** A wallet-signed swap, stored before it is sent so the exact bytes can be checked or re-sent. */
export interface SignedSwap {
  mint: string;
  rawAmount: string;
  /** The leg's full route: an expired swap is re-quoted with these, not mint->USDC defaults. */
  outputMint?: string;
  mode?: "ExactIn" | "ExactOut";
  outAmount?: string;
  signedTx: string;
  signature: string;
}

export interface SwapRecord {
  owner: string;
  swaps: SignedSwap[];
}

/** Server-side reconciliation of one signed swap (lib/server/pay.ts `swapOutcomes`). */
export type SwapState = "confirmed" | "failed" | "pending" | "expired";

/**
 * What to do with the signed swaps given their on-chain states. A pending swap may still land, so
 * nothing else is decided while one is pending (its identical bytes may be re-sent). Only an
 * expired swap, which can never land, is ever signed again.
 */
export function nextSwapStep(
  states: SwapState[],
):
  | { kind: "wait" }
  | { kind: "failed" }
  | { kind: "rebuild"; indices: number[] }
  | { kind: "done" } {
  if (states.length === 0 || states.includes("pending")) return { kind: "wait" };
  if (states.includes("failed")) return { kind: "failed" };
  const indices = states.flatMap((s, i) => (s === "expired" ? [i] : []));
  return indices.length > 0 ? { kind: "rebuild", indices } : { kind: "done" };
}

/**
 * A wallet-signed transaction our server sends (a donation, or a gift card's fee and receipt),
 * stored before it is sent. Until those exact bytes have a final outcome (confirmed, failed, or
 * expired: blockhash gone and never landed) nothing new is signed for this wallet.
 */
export interface PendingTx {
  owner: string;
  kind: "give" | "receipt";
  signedTx: string;
  signature: string;
  /** Shown again on recovery (a donation's quote). Plain data, never trusted for amounts. */
  detail?: unknown;
}

export interface PayProgress {
  /** Signatures of the swaps already sent for this plan. */
  swapSigs: string[];
  /** The signed swaps behind `swapSigs`, kept until every one has a final outcome. */
  signedSwaps?: SignedSwap[];
  /** True once every sent swap confirmed on chain. */
  swapsConfirmed: boolean;
  /** Payment handed to the merchant with no known outcome yet. */
  attempt: PaymentAttempt | null;
  /** A signed donation or receipt whose outcome is not final yet. */
  pendingTx?: PendingTx | null;
}

export type ResumeAt = "settle-payment" | "settle-tx" | "confirm-swaps" | "swap" | "pay";

export const NO_PROGRESS: PayProgress = { swapSigs: [], swapsConfirmed: false, attempt: null };

/** Where the next "pay" press picks up. Never back at "swap" once swaps were sent. */
export function resumeAt(p: PayProgress, legCount: number): ResumeAt {
  if (p.attempt) return "settle-payment";
  if (p.pendingTx) return "settle-tx";
  if (p.swapsConfirmed || legCount === 0) return "pay";
  if (p.swapSigs.length > 0) return "confirm-swaps";
  return "swap";
}

/** True when losing this flow would lose money-relevant state, so it must stay on screen. */
export function hasProgress(p: PayProgress): boolean {
  return p.attempt !== null || !!p.pendingTx || p.swapSigs.length > 0;
}

/**
 * A plan's quotes only gate starting from scratch. Once swaps are sent or a payment is pending,
 * the flow continues on fresh merchant quotes whatever the plan's age.
 */
export function canStart(p: PayProgress, planExpired: boolean): boolean {
  if (p.attempt) return false;
  return hasProgress(p) || !planExpired;
}

/** The plan fields that decide whether a purchase may start from scratch. */
export interface PlanGate {
  expiresAt: number;
  covered: boolean;
  balanceStale: boolean;
}

export type StartBlock = "expired" | "not_covered" | "balance_stale";

/**
 * Why a fresh purchase must not start on `plan` at `now`, or null when it may. Checked against the
 * current clock inside the wallet lock and again right before the first wallet signature: a render
 * (or a throttled timer) can lag behind the plan's expiry. Only a fresh start is gated; resuming
 * swaps or a payment already signed never is, so recovery keeps working on an old plan.
 */
export function startBlock(
  p: PayProgress,
  plan: PlanGate | null,
  now: number = Date.now(),
): StartBlock | null {
  if (!plan || hasProgress(p)) return null;
  if (plan.balanceStale) return "balance_stale";
  if (!plan.covered) return "not_covered";
  if (isExpired(plan.expiresAt, now)) return "expired";
  return null;
}

/** What the user is told when a fresh start is refused. Nothing was signed or sent at that point. */
export function startBlockMessage(b: StartBlock): string {
  const why =
    b === "expired"
      ? "These quotes expired"
      : b === "balance_stale"
        ? "Your wallet balance is out of date"
        : "This plan no longer covers the price";
  return `${why}, so nothing was signed or sent. Refresh the quote to continue.`;
}

const key = (owner: string) => `spend-the-bag:payment:${owner}`;
const swapKey = (owner: string) => `spend-the-bag:swaps:${owner}`;
const txKey = (owner: string) => `spend-the-bag:tx:${owner}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Writes and reads back. False means the record would not survive a reload, and the caller must
 * not send anything that depends on it.
 */
export function durableWrite(store: Store | undefined, k: string, value: string): boolean {
  if (!store) return false;
  try {
    store.setItem(k, value);
    return store.getItem(k) === value;
  } catch {
    return false;
  }
}

/**
 * Keeps a pending payment across reloads, so a fresh payment can't be started over it. Only while
 * this wallet's lock is held. A `"new"` payment is stored only into empty storage; an `"update"`
 * (e.g. marking it paid) only over the same signed bytes. Any other stored record is left alone:
 * that one may still settle, and an emptied slot means another tab already settled this one.
 */
export function saveAttempt(
  lock: WalletLock | null | undefined,
  store: Store | undefined,
  a: PaymentAttempt,
  mode: "new" | "update" = "new",
): boolean {
  if (!holds(lock, a.owner)) return false;
  const held = loadAttempt(store, a.owner);
  if (mode === "new" ? held !== null : held?.signedTx !== a.signedTx) return false;
  return durableWrite(store, key(a.owner), JSON.stringify(a));
}

export function loadAttempt(store: Store | undefined, owner: string): PaymentAttempt | null {
  try {
    const raw = store?.getItem(key(owner));
    if (!raw) return null;
    const { paidSig, ...a } = JSON.parse(raw) as PaymentAttempt;
    return a.owner === owner &&
      typeof a.signedTx === "string" &&
      typeof a.orderId === "string" &&
      typeof a.orderToken === "string"
      ? {
          ...a,
          swapSigs: Array.isArray(a.swapSigs) ? a.swapSigs : [],
          ...(typeof paidSig === "string" ? { paidSig } : {}),
        }
      : null;
  } catch {
    return null;
  }
}

/**
 * Drops a settled payment's record, only while the lock is held and only if storage still holds
 * this exact payment (never one another tab stored since). True when it was removed.
 */
export function clearAttempt(
  lock: WalletLock | null | undefined,
  store: Store | undefined,
  a: Pick<PaymentAttempt, "owner" | "signedTx">,
): boolean {
  if (!holds(lock, a.owner)) return false;
  if (loadAttempt(store, a.owner)?.signedTx !== a.signedTx) return false;
  try {
    store?.removeItem(key(a.owner));
    return true;
  } catch {
    return false;
  }
}

/**
 * The stored copy of `mine`, re-read inside the lock before settling it, or null when storage no
 * longer holds this exact payment (another tab settled it, and may have stored a newer one).
 */
export function reloadAttempt(
  store: Store | undefined,
  mine: Pick<PaymentAttempt, "owner" | "signedTx">,
): PaymentAttempt | null {
  const a = loadAttempt(store, mine.owner);
  return a?.signedTx === mine.signedTx ? a : null;
}

/**
 * Keeps signed swaps across reloads, so a lost submit response can't lead to selling again. A
 * stored record is replaced only when it is exactly `replacing`, the swaps this flow itself holds.
 */
export function saveSwaps(
  store: Store | undefined,
  r: SwapRecord,
  replacing: SignedSwap[] = [],
): boolean {
  const held = loadSwaps(store, r.owner);
  if (held && !sameSwaps(held.swaps, replacing)) return false;
  return durableWrite(store, swapKey(r.owner), JSON.stringify(r));
}

const sameSwaps = (a: SignedSwap[], b: SignedSwap[]) =>
  a.length === b.length && a.every((x, i) => x.signature === b[i]?.signature);

export function loadSwaps(store: Store | undefined, owner: string): SwapRecord | null {
  try {
    const raw = store?.getItem(swapKey(owner));
    if (!raw) return null;
    const r = JSON.parse(raw) as SwapRecord;
    const ok =
      r.owner === owner &&
      Array.isArray(r.swaps) &&
      r.swaps.length > 0 &&
      r.swaps.every(
        (s) =>
          typeof s?.signedTx === "string" &&
          typeof s.signature === "string" &&
          typeof s.mint === "string" &&
          typeof s.rawAmount === "string",
      );
    return ok ? r : null;
  } catch {
    return null;
  }
}

export function clearSwaps(store: Store | undefined, owner: string): void {
  try {
    store?.removeItem(swapKey(owner));
  } catch {}
}

export function loadPendingTx(store: Store | undefined, owner: string): PendingTx | null {
  try {
    const raw = store?.getItem(txKey(owner));
    if (!raw) return null;
    const t = JSON.parse(raw) as PendingTx;
    return t.owner === owner &&
      (t.kind === "give" || t.kind === "receipt") &&
      typeof t.signedTx === "string" &&
      typeof t.signature === "string"
      ? t
      : null;
  } catch {
    return null;
  }
}

/**
 * Stores signed bytes (read back) before they are sent. Only while the lock is held, and only into
 * an empty slot: a pending donation or receipt is never replaced by a new one.
 */
export function savePendingTx(
  lock: WalletLock | null | undefined,
  store: Store | undefined,
  t: PendingTx,
): boolean {
  if (!holds(lock, t.owner)) return false;
  if (loadPendingTx(store, t.owner) !== null) return false;
  return durableWrite(store, txKey(t.owner), JSON.stringify(t));
}

/** Drops a settled record, only while the lock is held and only if it is still this one. */
export function clearPendingTx(
  lock: WalletLock | null | undefined,
  store: Store | undefined,
  t: Pick<PendingTx, "owner" | "signature">,
): boolean {
  if (!holds(lock, t.owner)) return false;
  if (loadPendingTx(store, t.owner)?.signature !== t.signature) return false;
  try {
    store?.removeItem(txKey(t.owner));
    return true;
  } catch {
    return false;
  }
}

/** True once a sent transaction's outcome can never change, so its record may be dropped. */
export const txFinal = (s: SwapState) => s !== "pending";

/** A stored record whose outcome is not settled: no new purchase or donation may start over it. */
export function hasPendingRecord(store: Store | undefined, owner: string): boolean {
  return (
    loadAttempt(store, owner) !== null ||
    loadSwaps(store, owner) !== null ||
    loadPendingTx(store, owner) !== null
  );
}

/**
 * True when storage holds a payment or swaps this flow did not sign: another tab (or an earlier
 * visit) started them and their outcome may still be pending. Checked inside the wallet lock right
 * before anything is signed or stored; the caller then stops and recovers that record instead.
 */
export function foreignRecord(
  store: Store | undefined,
  owner: string,
  mine: Pick<PayProgress, "attempt" | "signedSwaps" | "pendingTx">,
): boolean {
  const a = loadAttempt(store, owner);
  if (a && a.signedTx !== mine.attempt?.signedTx) return true;
  const t = loadPendingTx(store, owner);
  if (t && t.signature !== mine.pendingTx?.signature) return true;
  const s = loadSwaps(store, owner);
  return s !== null && !sameSwaps(s.swaps, mine.signedSwaps ?? []);
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58, for a transaction's id: its first signature. */
export function base58(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += (digits[i] as number) << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "";
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += "1";
  }
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i] as number];
  return out;
}
