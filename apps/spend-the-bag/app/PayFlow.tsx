"use client";

import { type CallLogEntry, type Figure, isFigure, type UnsignedTx } from "@long-tail/core";
import { useWallet } from "@solana/wallet-adapter-react";
import { VersionedTransaction } from "@solana/web3.js";
import { useEffect, useRef, useState } from "react";
import { type FeeView, feeLine } from "../lib/fees";
import {
  base58,
  canStart,
  clearAttempt,
  clearPendingTx,
  clearSwaps,
  foreignRecord,
  hasProgress,
  loadAttempt,
  loadPendingTx,
  loadSwaps,
  NO_PROGRESS,
  nextSwapStep,
  type PaymentAttempt,
  type PayProgress,
  type PendingTx,
  reloadAttempt,
  resumeAt,
  type SignedSwap,
  type StartBlock,
  type SwapState,
  saveAttempt,
  savePendingTx,
  saveSwaps,
  startBlock,
  startBlockMessage,
  txFinal,
} from "../lib/payflow";
import type { OrderStatus } from "../lib/server/cryptorefills-mcp";
import type { GiveQuote } from "../lib/server/give";
import type { PaymentOutcome } from "../lib/server/pay";
import type { GivePlanResponse, PlanResponse } from "../lib/server/plan";
import { WalletBusy, type WalletLock, withWalletLock } from "../lib/walletlock";
import { SourceLink } from "./SourceLink";

type Step =
  | { kind: "idle" }
  | { kind: "swapping"; note: string }
  | { kind: "paying"; note: string; deadline?: number }
  | { kind: "settling" }
  | { kind: "unsettled"; note: string; paidSig?: string }
  | { kind: "swapped"; swapSigs: string[] }
  | {
      kind: "ordered";
      order: OrderStatus;
      orderToken: string;
      swapSigs: string[];
      paySig?: string;
    }
  | { kind: "given"; quote: GiveQuote; signature: string; swapSigs: string[] }
  | { kind: "failed"; error: string; swapSigs: string[]; block?: StartBlock }
  | { kind: "elsewhere" };

interface QuoteResponse {
  tx: UnsignedTx;
  orderId: string;
  orderToken: string;
  amountUsdc: Figure<number>;
  fee: FeeView;
  receipt: UnsignedTx | null;
  payTo: string;
  opensAccount: boolean;
  description: string;
  callLog: CallLogEntry[];
}

const explorer = (sig: string) => `https://solscan.io/tx/${sig}`;
const toBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const store = () => (typeof window === "undefined" ? undefined : window.localStorage);
const NOT_SAVED =
  "This browser could not save the signed transaction, so nothing was sent. Free up browser storage or leave private browsing, then try again.";

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as T | { error: string };
  if (json && typeof json === "object" && "error" in json) throw new Error(json.error);
  return json as T;
}

async function get<T>(url: string): Promise<T> {
  const json = (await (await fetch(url, { cache: "no-store" })).json()) as T | { error: string };
  if (json && typeof json === "object" && "error" in json) throw new Error(json.error);
  return json as T;
}

/**
 * Swap, then pay, then receipt (spec 001 US3). The server prepares each transaction; the wallet
 * signs. Quoting creates the provider's order and a payment whose blockhash lives about a minute,
 * so it is fetched only after the swaps confirm and goes straight to the wallet; if it lapses, one
 * fresh quote (a new order; the unpaid one expires at the provider) is fetched automatically.
 *
 * Progress is kept (lib/payflow.ts): signed swaps and the signed payment are written to storage
 * (and read back) before they are sent. A retry or reload reconciles each stored swap on chain and
 * only re-sends its identical bytes; only an expired swap is signed again. Once a signed payment has
 * been sent no new payment is offered until that one's outcome is known, and a paid one
 * stays recorded until its order is retrieved or the user resolves it.
 * `onLockChange(true)` tells the parent to keep this flow mounted whatever the plan's age. With no
 * `plan`, the flow only recovers what a stored record left unfinished.
 *
 * Every step that signs, stores or settles runs inside the wallet's purchase lock
 * (lib/walletlock.ts), shared by all tabs, and re-reads the stored records right before signing or
 * storing. If another tab holds the lock or a record this flow did not sign, nothing is signed:
 * `onRecover` hands the wallet to the recovery flow instead.
 */
export function PayFlow({
  plan,
  owner,
  country,
  expired,
  onLockChange,
  onReplan,
  onRecover,
  onDone,
}: {
  /** A gift card plan, or a Give plan (donation to a registry charity). */
  plan: PlanResponse | GivePlanResponse | null;
  owner: string;
  country: string;
  /** The plan's quotes lapsed: blocks starting from scratch, not finishing what was started. */
  expired: boolean;
  onLockChange?: (locked: boolean) => void;
  onReplan?: () => void;
  /** Another tab holds this wallet's purchase: recover that one instead of starting this one. */
  onRecover?: () => void;
  onDone?: () => void;
}) {
  const wallet = useWallet();
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [giveQuote, setGiveQuote] = useState<GiveQuote | null>(null);
  const [now, setNow] = useState(Date.now());
  const progress = useRef<PayProgress>({ ...NO_PROGRESS });
  const checked = useRef<string | null>(null);
  /** The wallet lock while `exclusive` holds it; storage writes of the payment record need it. */
  const lock = useRef<WalletLock | null>(null);
  /** The gift card's fee and receipt transaction, once sent. */
  const receiptSig = useRef<string | null>(null);
  /** Why the fee and receipt are not (yet) on chain, shown with the order. */
  const [receiptNote, setReceiptNote] = useState<string | null>(null);
  /** Second click needed before a paid payment's record is removed (replaces window.confirm). */
  const [confirmResolve, setConfirmResolve] = useState(false);
  const confirmBox = useRef<HTMLDivElement>(null);
  const resolveTrigger = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    if (step.kind !== "paying" || !step.deadline) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [step]);

  // A payment or swaps left unsettled by an earlier page load block paying again until settled.
  // Declared before the lock effect so the restored progress counts on the first render. The
  // recovery flow (no plan) always asks for the lock: another tab may be mid-purchase.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per wallet
  useEffect(() => {
    if (
      progress.current.attempt ||
      progress.current.pendingTx ||
      progress.current.signedSwaps?.length
    )
      return;
    // Once per wallet: a second run (e.g. React's dev double effect) would find its own lock held.
    if (checked.current === owner) return;
    checked.current = owner;
    const saved = loadAttempt(store(), owner);
    if (saved)
      progress.current = { swapSigs: saved.swapSigs, swapsConfirmed: true, attempt: saved };
    const pendingTx = loadPendingTx(store(), owner);
    if (pendingTx) progress.current = { ...progress.current, pendingTx };
    if (saved || pendingTx || loadSwaps(store(), owner) || !plan) void exclusive(recover);
  }, [owner]);

  useEffect(() => {
    if (step.kind !== "unsettled") setConfirmResolve(false);
  }, [step.kind]);

  // The trigger unmounts when the confirm opens; move focus into it like a native dialog would,
  // and hand it back to the trigger when the confirm closes without resolving.
  useEffect(() => {
    if (confirmResolve) {
      confirmBox.current?.querySelector("button")?.focus();
    } else if (wasConfirming.current) {
      requestAnimationFrame(() => resolveTrigger.current?.focus());
    }
    wasConfirming.current = confirmResolve;
  }, [confirmResolve]);

  useEffect(() => {
    const locked =
      step.kind === "swapping" ||
      step.kind === "paying" ||
      step.kind === "settling" ||
      step.kind === "unsettled" ||
      step.kind === "ordered" ||
      step.kind === "given" ||
      step.kind === "swapped" ||
      hasProgress(progress.current);
    onLockChange?.(locked);
  }, [step, onLockChange]);

  const walletOk = wallet.publicKey?.toBase58() === owner && wallet.signTransaction;

  /** Runs `fn` holding this wallet's purchase lock; if another tab has it, nothing runs. */
  async function exclusive(fn: () => Promise<void>) {
    try {
      await withWalletLock(
        owner,
        async (held) => {
          lock.current = held;
          try {
            await fn();
          } finally {
            lock.current = null;
          }
        },
        { locks: typeof navigator === "undefined" ? undefined : navigator.locks },
      );
    } catch (err) {
      if (err instanceof WalletBusy || err instanceof RecordElsewhere) return elsewhere();
      setStep({
        kind: "failed",
        error: friendlyError(err),
        swapSigs: progress.current.swapSigs,
      });
    }
  }

  function elsewhere() {
    setStep({ kind: "elsewhere" });
    onRecover?.();
  }

  /** Inside the lock, right before signing or storing: stop if storage holds another purchase. */
  function assertOwnRecords() {
    if (foreignRecord(store(), owner, progress.current)) throw new RecordElsewhere();
  }

  /**
   * Inside the lock, on the current clock: a fresh start (nothing signed yet) needs a plan that is
   * covered, on a fresh balance and not expired. Checked when the lock is taken and again right
   * before the first wallet signature; never blocks resuming what was already signed.
   */
  function assertMayStart() {
    const b = startBlock(progress.current, plan, Date.now());
    if (b) throw new PlanNotStartable(b);
  }

  /** Picks up whatever storage holds for this wallet (run inside the lock). */
  async function recover(): Promise<void> {
    const saved = loadAttempt(store(), owner);
    if (saved) {
      progress.current = { swapSigs: saved.swapSigs, swapsConfirmed: true, attempt: saved };
      return settleNow();
    }
    const pendingTx = loadPendingTx(store(), owner);
    if (pendingTx) {
      progress.current = { ...progress.current, pendingTx };
      return settlePendingNow();
    }
    const swaps = loadSwaps(store(), owner);
    if (!swaps) {
      // Nothing left to recover (another tab may have finished it).
      setStep({ kind: "idle" });
      if (!plan) onDone?.();
      return;
    }
    progress.current = {
      swapSigs: swaps.swaps.map((x) => x.signature),
      signedSwaps: swaps.swaps,
      swapsConfirmed: false,
      attempt: null,
    };
    return runNow();
  }

  /**
   * Reconciles every stored swap until each has a final outcome. Pending swaps get their identical
   * bytes re-sent (same signature, so they can land at most once); only expired swaps, which can
   * never land, are signed again.
   */
  async function settleSwaps() {
    for (let i = 0; i < 40; i++) {
      const swaps = progress.current.signedSwaps ?? [];
      let states: SwapState[];
      try {
        ({ states } = await post<{ states: SwapState[] }>("/api/submit/outcome", {
          signed: swaps.map((x) => x.signedTx),
        }));
      } catch {
        await sleep(1500);
        continue;
      }
      const next = nextSwapStep(states);
      if (next.kind === "done") {
        progress.current = { ...progress.current, swapsConfirmed: true, signedSwaps: [] };
        clearSwaps(store(), owner);
        return;
      }
      if (next.kind === "failed") {
        // Every outcome is final: a failed swap moved nothing, the others are settled.
        progress.current = { ...progress.current, signedSwaps: [] };
        clearSwaps(store(), owner);
        throw new SwapFailed();
      }
      if (next.kind === "rebuild") {
        const kept = swaps.filter((_, k) => !next.indices.includes(k));
        await swap(
          next.indices.map((k) => swaps[k] as SignedSwap),
          kept,
        );
        continue;
      }
      if (i % 4 === 3) {
        const pending = swaps.filter((_, k) => states[k] === "pending");
        // Identical bytes only; a copy that already landed is refused, which is fine.
        await post("/api/submit", { signed: pending.map((x) => x.signedTx) }).catch(() => {});
      }
      await sleep(1500);
    }
    throw new Error("The swaps did not confirm in time. Check your wallet, then check again.");
  }

  /** Signs fresh swaps for `legs`, stores them with `kept` (read back), then sends them. */
  async function swap(
    legs: {
      mint: string;
      rawAmount: string;
      outputMint?: string;
      mode?: "ExactIn" | "ExactOut";
      outAmount?: string;
    }[],
    kept: SignedSwap[] = [],
  ) {
    if (!wallet.signAllTransactions) throw new Error("This wallet can't sign transactions.");
    assertOwnRecords();
    setStep({ kind: "swapping", note: "Getting fresh swap quotes..." });
    const { txs } = await post<{ txs: UnsignedTx[] }>("/api/swap", {
      owner,
      legs: legs.map((l) => ({
        mint: l.mint,
        rawAmount: l.rawAmount,
        ...(l.outputMint ? { outputMint: l.outputMint } : {}),
        ...(l.mode ? { mode: l.mode } : {}),
        ...(l.outAmount ? { outAmount: l.outAmount } : {}),
      })),
    });
    if (txs.length !== legs.length) throw new Error("The swap quotes did not match the plan.");
    // The swap quote round trip can outlive the plan: recheck before the first signature.
    assertMayStart();
    setStep({
      kind: "swapping",
      note: `Approve ${txs.length} swap(s) in your wallet.`,
    });
    const signed = await wallet.signAllTransactions(
      txs.map((t) => VersionedTransaction.deserialize(toBytes(t.base64))),
    );
    const fresh: SignedSwap[] = signed.map((t, k) => {
      const sig = t.signatures[0];
      if (!sig || sig.every((b) => b === 0)) throw new Error("The wallet did not sign the swaps.");
      const leg = legs[k] as {
        mint: string;
        rawAmount: string;
        outputMint?: string;
        mode?: "ExactIn" | "ExactOut";
        outAmount?: string;
      };
      return {
        mint: leg.mint,
        rawAmount: leg.rawAmount,
        ...(leg.outputMint ? { outputMint: leg.outputMint } : {}),
        ...(leg.mode ? { mode: leg.mode } : {}),
        ...(leg.outAmount ? { outAmount: leg.outAmount } : {}),
        signedTx: toB64(t.serialize()),
        signature: base58(sig),
      };
    });
    const all = [...kept, ...fresh];
    assertOwnRecords();
    // Stored before anything is sent: from here on a retry checks these, never sells again.
    if (!saveSwaps(store(), { owner, swaps: all }, progress.current.signedSwaps ?? []))
      throw new Error(NOT_SAVED);
    progress.current = {
      ...progress.current,
      signedSwaps: all,
      swapSigs: all.map((x) => x.signature),
    };
    setStep({ kind: "swapping", note: "Sending the swaps..." });
    try {
      await post("/api/submit", { signed: fresh.map((x) => x.signedTx) });
    } catch {
      // Lost or partial submit: reconciliation decides what landed.
    }
  }

  async function signPayment(plan: PlanResponse): Promise<{
    q: QuoteResponse;
    signedTx: string;
    signedAt: number;
    receipt?: { signedTx: string; signature: string };
  }> {
    if (!wallet.signTransaction) throw new Error("This wallet can't sign transactions.");
    const signedAt = Date.now();
    const q = await post<QuoteResponse>("/api/order/quote", {
      owner,
      country,
      productId: plan.product.id,
      value: plan.denomination,
      email,
      planUsdc: isFigure(plan.needUsdc) ? plan.needUsdc.value : null,
    });
    setQuote(q);
    const sol = q.opensAccount
      ? " Your wallet pays the Solana network fee, plus about 0.002 SOL to open the card provider's USDC account."
      : " Your wallet pays a small Solana network fee.";
    setStep({
      kind: "paying",
      note: q.receipt
        ? `Approve paying ${q.amountUsdc.value.toFixed(2)} USDC, and its receipt, in your wallet. ${feeLine(q.fee)}${sol}`
        : `Approve paying ${q.amountUsdc.value.toFixed(2)} USDC in your wallet. ${feeLine(q.fee)}${sol}`,
      deadline: Date.parse(q.tx.expiresAt),
    });
    assertOwnRecords();
    // With no swaps this is the first signature: the quote round trip can outlive the plan.
    assertMayStart();
    // Sign only: our server checks the payment's shape and sends it.
    const tx = VersionedTransaction.deserialize(toBytes(q.tx.base64));
    const sent = tx.message.serialize();
    // The fee and receipt are signed in the same approval, and sent only once the payment
    // confirmed: a payment that fails never costs a fee.
    let receipt: { signedTx: string; signature: string } | undefined;
    let signed: VersionedTransaction;
    if (q.receipt) {
      if (!wallet.signAllTransactions) throw new Error("This wallet can't sign transactions.");
      const [p, r] = await wallet.signAllTransactions([
        tx,
        VersionedTransaction.deserialize(toBytes(q.receipt.base64)),
      ]);
      const rSig = r?.signatures[0];
      if (!p || !r || !rSig || rSig.every((b) => b === 0))
        throw new Error("The wallet did not sign the receipt. Nothing was paid.");
      signed = p;
      receipt = { signedTx: toB64(r.serialize()), signature: base58(rSig) };
    } else signed = await wallet.signTransaction(tx);
    // Never sent, so nothing can be charged: safe to discard and quote again.
    if (Date.now() > Date.parse(q.tx.expiresAt)) throw new QuoteExpired();
    // Some wallets add their own instructions before signing. The receipt records a hash of the
    // exact payment, and our server sends only the payment it built, so stop here with a reason.
    if (!sameBytes(sent, signed.message.serialize()))
      throw new Error(
        "Your wallet changed the payment before signing it, so it can't be checked. Nothing was paid. Try another wallet, such as Solflare.",
      );
    const sig = signed.signatures[0];
    if (!sig || sig.every((b) => b === 0)) throw new Error("The wallet did not sign the payment.");
    return { q, signedTx: toB64(signed.serialize()), signedAt, ...(receipt ? { receipt } : {}) };
  }

  async function pay(plan: PlanResponse) {
    let signed: Awaited<ReturnType<typeof signPayment>>;
    try {
      signed = await signPayment(plan);
    } catch (err) {
      if (!(err instanceof QuoteExpired)) throw err;
      signed = await signPayment(plan);
    }
    const attempt: PaymentAttempt = {
      owner,
      orderId: signed.q.orderId,
      orderToken: signed.q.orderToken,
      signedTx: signed.signedTx,
      amountUsdc: signed.q.amountUsdc.value,
      swapSigs: progress.current.swapSigs,
      signedAt: signed.signedAt,
      ...(signed.receipt
        ? { receiptTx: signed.receipt.signedTx, receiptSig: signed.receipt.signature }
        : {}),
    };
    assertOwnRecords();
    // Stored (and read back) before it leaves the browser: if the answer is lost, this is what
    // gets settled. Not stored means not sent, and a stored payment is never replaced.
    if (!saveAttempt(lock.current, store(), attempt)) throw new Error(NOT_SAVED);
    progress.current = { ...progress.current, attempt };
    setStep({ kind: "paying", note: "Sending the payment..." });
    try {
      await post("/api/order/pay", { owner, signedTx: attempt.signedTx });
    } catch {
      // It may have landed anyway (or already): its own signature decides, below.
    }
    return settleNow();
  }

  async function finish(order: OrderStatus, orderToken: string, paySig?: string) {
    const a = progress.current.attempt;
    // The payment confirmed: now the fee and receipt go out. Their record is stored before
    // the payment's is dropped, so neither is ever lost; the bytes can land at most once, and if
    // they expire no fee is charged and no points are recorded.
    let receipt: PendingTx | null = null;
    if (a?.receiptTx && a.receiptSig) {
      receipt = { owner, kind: "receipt", signedTx: a.receiptTx, signature: a.receiptSig };
      const stored = loadPendingTx(store(), owner)?.signature === receipt.signature;
      if (!stored && !savePendingTx(lock.current, store(), receipt)) {
        // The payment record stays, so a reload retries the receipt from it.
        receipt = null;
        setReceiptNote(
          "This browser could not save the fee and receipt, so they were not sent yet. Reload this page to retry.",
        );
      } else progress.current = { ...progress.current, pendingTx: receipt };
    }
    if (a && (receipt || !a.receiptTx)) {
      progress.current = { ...progress.current, attempt: null };
      clearAttempt(lock.current, store(), a);
    }
    setStep({
      kind: "ordered",
      order,
      orderToken,
      swapSigs: progress.current.swapSigs,
      ...(paySig ? { paySig } : {}),
    });
    void poll(order.order_id, orderToken, paySig);
    if (!receipt) return;
    receiptSig.current = receipt.signature;
    try {
      const state = await settleTx(receipt);
      if (state !== "confirmed") {
        receiptSig.current = null;
        setReceiptNote(
          "The fee and receipt did not go through, so no fee was charged and no points were recorded for this card.",
        );
      }
    } catch (err) {
      if (!(err instanceof TxPending)) throw err;
      setReceiptNote(
        `The fee and receipt have not confirmed yet${err.sendError ? ` (sending failed: ${err.sendError})` : ""}. They stay saved in this browser and are checked again on your next visit.`,
      );
    }
  }

  /** Looks the paid order up with the buyer's own order token. */
  async function retrieveOrder(a: PaymentAttempt, paidSig: string) {
    let order: OrderStatus;
    try {
      order = await get<OrderStatus>(
        `/api/order/${encodeURIComponent(a.orderId)}?ot=${encodeURIComponent(a.orderToken)}`,
      );
    } catch {
      // The record stays: a reload or "Check again" retries, and no new purchase starts over it.
      setStep({
        kind: "unsettled",
        note: `Your payment went through, but the card provider has not confirmed order ${a.orderId} yet. Do not pay again: check again later, or contact Cryptorefills support with the order id and the payment link.`,
        paidSig,
      });
      return;
    }
    return finish(order, a.orderToken, paidSig);
  }

  /** Settles the pending payment on chain; the same signed bytes can't execute twice. */
  const settle = () =>
    exclusive(() => (progress.current.attempt ? settleNow() : settlePendingNow()));

  async function settleNow() {
    const mine = progress.current.attempt;
    if (!mine) return;
    // Inside the lock: this tab's copy may be stale. Another tab may have settled it (and stored a
    // newer payment) meanwhile; then storage is left alone and the recovery flow shows that one.
    const a = reloadAttempt(store(), mine);
    if (!a) {
      progress.current = { ...progress.current, attempt: null };
      throw new RecordElsewhere();
    }
    progress.current = { ...progress.current, attempt: a };
    setStep({ kind: "settling" });
    if (a.paidSig) return retrieveOrder(a, a.paidSig);
    for (let i = 0; i < 40; i++) {
      try {
        const r = await post<PaymentOutcome>("/api/order/outcome", {
          owner: a.owner,
          signedTx: a.signedTx,
        });
        if (r.state === "not_paid") {
          progress.current = { ...progress.current, attempt: null };
          clearAttempt(lock.current, store(), a);
          setStep({
            kind: "failed",
            error: "The payment did not go through. Nothing was charged.",
            swapSigs: progress.current.swapSigs,
          });
          return;
        }
        if (r.state === "paid") {
          // Paid: kept, with its signature, until the order is retrieved or the user resolves it.
          const paid = { ...a, paidSig: r.signature };
          progress.current = { ...progress.current, attempt: paid };
          saveAttempt(lock.current, store(), paid, "update");
          return retrieveOrder(paid, r.signature);
        }
        // Still pending: re-send the identical bytes now and then (they land at most once).
        if (i % 4 === 3)
          await post("/api/order/pay", { owner: a.owner, signedTx: a.signedTx }).catch(() => {});
      } catch {
        // Keep checking; nothing new is paid meanwhile.
      }
      await sleep(3000);
    }
    setStep({
      kind: "unsettled",
      note: "We could not confirm yet whether your payment went through. Check again before paying.",
    });
  }

  /** The user says a paid order is sorted out (e.g. with support): only then is the record dropped. */
  function resolvePaid() {
    void exclusive(async () => {
      const mine = progress.current.attempt;
      // Only this payment's record: never one another tab stored since.
      if (!mine || !clearAttempt(lock.current, store(), mine)) throw new RecordElsewhere();
      progress.current = { ...progress.current, attempt: null };
      setConfirmResolve(false);
      setStep({ kind: "idle" });
      onDone?.();
    });
  }

  /**
   * The donation (Give): one transaction the user's wallet signs and pays the network fee for,
   * sending the chosen amount to the registry charity and any fee on top. Sent through our server,
   * then reconciled by its own signature: the same bytes can land at most once.
   */
  async function give(plan: GivePlanResponse) {
    if (!wallet.signTransaction) throw new Error("This wallet can't sign transactions.");
    const q = await post<GiveQuote>("/api/give/quote", {
      owner,
      charityId: plan.charity.id,
      amountUsdc: plan.amountUsdc,
    });
    setGiveQuote(q);
    setStep({
      kind: "paying",
      note: `Approve giving ${q.asset === "SOL" ? `${(Number(q.solLamports ?? 0) / 1e9).toFixed(4)} SOL` : `${q.amountUsdc.toFixed(2)} USDC`} to ${q.charity.name} in your wallet. ${feeLine(q.fee)}`,
      deadline: Date.parse(q.tx.expiresAt),
    });
    assertOwnRecords();
    assertMayStart();
    const signed = await wallet.signTransaction(
      VersionedTransaction.deserialize(toBytes(q.tx.base64)),
    );
    if (Date.now() > Date.parse(q.tx.expiresAt))
      throw new Error(
        "The donation expired before the wallet signed. Nothing was sent; try again.",
      );
    const sig = signed.signatures[0];
    if (!sig || sig.every((b) => b === 0)) throw new Error("The wallet did not sign the donation.");
    const t: PendingTx = {
      owner,
      kind: "give",
      signedTx: toB64(signed.serialize()),
      signature: base58(sig),
      detail: q,
    };
    assertOwnRecords();
    // Stored (and read back) before it is sent: a reload or retry reconciles these exact bytes and
    // no second donation is built while they may still land.
    if (!savePendingTx(lock.current, store(), t)) throw new Error(NOT_SAVED);
    progress.current = { ...progress.current, pendingTx: t };
    setStep({ kind: "paying", note: "Sending the donation..." });
    return settlePendingNow();
  }

  /**
   * Sends a stored donation or receipt (its identical bytes only, so it lands at most once) and
   * checks it by its own signature. The record is dropped only once the outcome is final:
   * confirmed, failed, or expired (blockhash gone and never landed). Still pending: kept, and
   * `TxPending` says so.
   */
  async function settleTx(t: PendingTx): Promise<SwapState> {
    let sendError: string | null = null;
    try {
      await post("/api/submit", { signed: [t.signedTx] });
    } catch (err) {
      // It may have landed anyway (or already): reconciliation decides.
      sendError = err instanceof Error ? err.message : String(err);
    }
    for (let i = 0; i < 40; i++) {
      await sleep(1500);
      let state: SwapState | undefined;
      try {
        ({
          states: [state],
        } = await post<{ states: SwapState[] }>("/api/submit/outcome", { signed: [t.signedTx] }));
      } catch {
        continue;
      }
      if (state && txFinal(state)) {
        clearPendingTx(lock.current, store(), t);
        progress.current = { ...progress.current, pendingTx: null };
        return state;
      }
      if (i % 4 === 3) await post("/api/submit", { signed: [t.signedTx] }).catch(() => {});
    }
    throw new TxPending(sendError);
  }

  /** Settles the stored donation or receipt (run inside the lock). */
  async function settlePendingNow(): Promise<void> {
    const mine = progress.current.pendingTx;
    if (!mine) return;
    const t = loadPendingTx(store(), owner);
    if (t?.signature !== mine.signature) {
      progress.current = { ...progress.current, pendingTx: null };
      throw new RecordElsewhere();
    }
    let state: SwapState;
    try {
      state = await settleTx(t);
    } catch (err) {
      if (!(err instanceof TxPending)) throw err;
      const what = t.kind === "give" ? "donation" : "fee and receipt";
      setStep({
        kind: "unsettled",
        note: `The ${what} has not confirmed yet${err.sendError ? ` (sending failed: ${err.sendError})` : ""}. It stays saved here and nothing new can be signed until it settles; it can land at most once: ${explorer(t.signature)}`,
      });
      return;
    }
    if (t.kind === "receipt") {
      receiptSig.current = state === "confirmed" ? t.signature : null;
      setReceiptNote(
        state === "confirmed"
          ? null
          : "The fee and receipt did not go through, so no fee was charged and no points were recorded for this card.",
      );
      // Anything else this wallet left unfinished comes next.
      return recover();
    }
    if (state !== "confirmed")
      throw new Error("The donation did not go through. Nothing was sent.");
    const q = giveQuoteOf(t.detail);
    if (!q) {
      setStep({ kind: "idle" });
      if (!plan) onDone?.();
      return;
    }
    setStep({
      kind: "given",
      quote: q,
      signature: t.signature,
      swapSigs: progress.current.swapSigs,
    });
  }

  const run = () => exclusive(runNow);

  async function runNow() {
    // This tab's progress may be stale: never act on it over a record another tab stored since.
    assertOwnRecords();
    const at = resumeAt(progress.current, plan ? plan.legs.length : 1);
    if (at === "settle-payment") return settleNow();
    if (at === "settle-tx") return settlePendingNow();
    try {
      // The button may still be enabled on a plan that lapsed since the last render.
      assertMayStart();
      if (!wallet.signAllTransactions || !wallet.signTransaction)
        throw new Error("This wallet can't sign transactions.");
      if (at === "swap") {
        if (!plan) return;
        await swap(plan.legs);
      }
      if (at === "swap" || at === "confirm-swaps") {
        setStep({ kind: "swapping", note: "Waiting for the swaps to confirm..." });
        await settleSwaps();
      }
      // Recovering without a plan: the USDC is in the wallet; a fresh plan counts it.
      if (!plan) {
        setStep({ kind: "swapped", swapSigs: progress.current.swapSigs });
        return;
      }
      if (plan.kind === "give") await give(plan);
      else await pay(plan);
    } catch (err) {
      if (err instanceof RecordElsewhere) return elsewhere();
      setStep({
        kind: "failed",
        error: friendlyError(err),
        swapSigs: progress.current.swapSigs,
        ...(err instanceof PlanNotStartable ? { block: err.block } : {}),
      });
    }
  }

  function replan() {
    // Only reachable once every swap outcome is final (the record is then cleared).
    progress.current = { ...NO_PROGRESS };
    setStep({ kind: "idle" });
    onReplan?.();
  }

  async function poll(orderId: string, orderToken: string, paySig?: string) {
    for (let i = 0; i < 60; i++) {
      await sleep(6000);
      try {
        const order = await get<OrderStatus>(
          `/api/order/${encodeURIComponent(orderId)}?ot=${encodeURIComponent(orderToken)}`,
        );
        setStep({
          kind: "ordered",
          order,
          orderToken,
          swapSigs: progress.current.swapSigs,
          ...(paySig ? { paySig } : {}),
        });
        if (order.status !== "processing") return;
      } catch {
        // Keep polling; the receipt shows the last known state.
      }
    }
  }

  if (!walletOk)
    return (
      <p className="muted" role="status">
        Connect the wallet you planned with to pay.
      </p>
    );

  const busy = step.kind === "swapping" || step.kind === "paying";
  const secondsLeft =
    step.kind === "paying" && step.deadline
      ? Math.max(0, Math.ceil((step.deadline - now) / 1000))
      : null;
  const p = progress.current;
  const resume = resumeAt(p, plan ? plan.legs.length : 1);
  const startable = canStart(p, expired);
  const swapFailed = step.kind === "failed" && step.error === SWAP_FAILED;

  return (
    <div className="pay">
      {!plan && step.kind === "idle" && hasProgress(p) && (
        <p className="muted" role="status">
          Checking a purchase this wallet started earlier...
        </p>
      )}
      {!plan &&
        step.kind === "failed" &&
        (p.signedSwaps?.length ? (
          <button type="button" className="primary" onClick={run}>
            Check the swaps again
          </button>
        ) : (
          onDone && (
            <button type="button" onClick={onDone}>
              Plan with what you hold now
            </button>
          )
        ))}
      {step.kind === "swapped" && (
        <>
          <SwapLinks
            sigs={step.swapSigs}
            note="Your earlier swaps went through; the USDC is in your wallet."
          />
          {onDone && (
            <button type="button" className="primary" onClick={onDone}>
              Plan with what you hold now
            </button>
          )}
        </>
      )}
      {plan && (step.kind === "idle" || step.kind === "failed") && (
        <>
          {plan.kind === "gift" && (
            <label className="field">
              Email for the card
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </label>
          )}
          <p className="muted" role="status">
            {plan.kind === "give"
              ? resume === "pay" && p.swapsConfirmed
                ? "Your swaps are done. One approval left: the donation. Your wallet pays a small SOL network fee."
                : plan.legs.length > 0
                  ? "Two approvals: the swaps to USDC (a dollar-pegged token), then the donation. Your wallet pays a small SOL network fee."
                  : "One approval: the donation. Your wallet pays a small SOL network fee."
              : resume === "pay" && p.swapsConfirmed
                ? "Your swaps are done. One approval left: the USDC payment. Your wallet pays a small SOL network fee."
                : plan.legs.length > 0
                  ? "Two approvals: the swaps to USDC (a dollar-pegged token), then the payment. Your wallet pays a small SOL network fee for each."
                  : "One approval: the USDC payment. Your wallet pays a small SOL network fee."}
          </p>
          {!startable && expired && <p className="muted">Refresh the quote to pay.</p>}
          {!swapFailed && (
            <button
              type="button"
              className="primary"
              disabled={!startable || (plan.kind === "gift" && !/^\S+@\S+\.\S+$/.test(email))}
              onClick={run}
            >
              {resume === "pay" && p.swapsConfirmed
                ? plan.kind === "give"
                  ? "Give with your USDC"
                  : "Pay with your USDC"
                : resume === "confirm-swaps"
                  ? "Check the swaps again"
                  : step.kind === "failed"
                    ? "Try again"
                    : plan.kind === "give"
                      ? plan.legs.length > 0
                        ? "Swap and give"
                        : "Give"
                      : "Swap and pay"}
            </button>
          )}
          {/* The parent offers its own refresh once its timer sees the lapse; until then, here. */}
          {step.kind === "failed" &&
            step.block &&
            !hasProgress(p) &&
            !expired &&
            !plan.balanceStale &&
            onReplan && (
              <button type="button" onClick={replan}>
                Refresh quote
              </button>
            )}
          {step.kind === "failed" &&
            p.swapSigs.length > 0 &&
            !p.signedSwaps?.length &&
            onReplan && (
              <button type="button" onClick={replan}>
                Plan again with what you hold now
              </button>
            )}
        </>
      )}
      {busy && (
        <p role="status" aria-live="polite">
          {step.note}
          {secondsLeft !== null && ` ${secondsLeft}s left.`}
        </p>
      )}
      {step.kind === "settling" && (
        <p role="status" aria-live="polite">
          Checking whether your payment went through. Please don&apos;t pay again...
        </p>
      )}
      {step.kind === "unsettled" && (
        <>
          <p className="error" role="alert">
            {step.note}
          </p>
          {step.paidSig && (
            <p className="muted">
              <a href={explorer(step.paidSig)} target="_blank" rel="noreferrer">
                Payment on Solscan
              </a>
            </p>
          )}
          <button type="button" className="primary" onClick={() => void settle()}>
            Check again
          </button>
          {step.paidSig && !confirmResolve && (
            <button type="button" ref={resolveTrigger} onClick={() => setConfirmResolve(true)}>
              I have my card or support has my order
            </button>
          )}
          {step.paidSig && confirmResolve && (
            <div
              ref={confirmBox}
              className="confirm-box"
              role="alertdialog"
              aria-label="Remove payment record"
              aria-describedby="resolve-payment-warning"
              onKeyDown={(e) => {
                if (e.key === "Escape") setConfirmResolve(false);
              }}
            >
              <p className="muted" id="resolve-payment-warning">
                Only do this once you have your card or Cryptorefills support has your order. The
                payment record will be removed from this browser.
              </p>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setConfirmResolve(false);
                  resolvePaid();
                }}
              >
                Yes, remove the record
              </button>
              <button type="button" onClick={() => setConfirmResolve(false)}>
                Cancel
              </button>
            </div>
          )}
        </>
      )}
      {step.kind === "failed" && (
        <p className="error" role="alert">
          {step.error}
        </p>
      )}
      {step.kind === "elsewhere" && (
        <>
          <p className="error" role="alert">
            Another tab is working on a purchase from this wallet. Finish it there first; nothing
            was signed here.
          </p>
          <button type="button" className="primary" onClick={() => void exclusive(recover)}>
            Check again
          </button>
        </>
      )}
      {quote && (step.kind === "paying" || step.kind === "ordered") && (
        <>
          <p className="muted">
            Order {quote.orderId}: {quote.amountUsdc.value.toFixed(2)} USDC
            <SourceLink figure={quote.amountUsdc} log={quote.callLog} />
          </p>
          <p className="muted fee-line">{feeLine(quote.fee)}</p>
        </>
      )}
      {giveQuote && step.kind === "paying" && (
        <ul className="legs">
          <li>
            To {giveQuote.charity.name}:{" "}
            {giveQuote.asset === "SOL"
              ? `≈${(Number(giveQuote.solLamports ?? 0) / 1e9).toFixed(4)} SOL (${giveQuote.amountUsdc.toFixed(2)} USDC)`
              : `${giveQuote.amountUsdc.toFixed(2)} USDC`}
          </li>
          <li className="fee-line">{feeLine(giveQuote.fee)}</li>
          <li>Total from your wallet: {giveQuote.totalUsdc.toFixed(2)} USDC</li>
        </ul>
      )}
      {step.kind === "given" && (
        <GiveReceipt
          quote={step.quote}
          signature={step.signature}
          swapSigs={step.swapSigs}
          {...(onDone ? { onDone } : {})}
        />
      )}
      {step.kind === "ordered" && (
        <Receipt
          order={step.order}
          swapSigs={step.swapSigs}
          {...(step.paySig ? { paySig: step.paySig } : {})}
          {...(receiptSig.current ? { receiptSig: receiptSig.current } : {})}
          {...(onDone ? { onDone } : {})}
        />
      )}
      {receiptNote && (
        <p className="error" role="alert">
          {receiptNote}
        </p>
      )}
      {step.kind === "failed" && step.swapSigs.length > 0 && (
        <SwapLinks
          sigs={step.swapSigs}
          note={
            p.swapsConfirmed
              ? "Your swaps went through; the USDC is in your wallet."
              : "Swaps sent so far:"
          }
        />
      )}
    </div>
  );
}

const SWAP_FAILED = "A swap failed on chain. Nothing was paid; plan again.";

/** Plain-language mapping for the wallet errors users actually hit; unknown errors pass through. */
function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/reject|denied|cancel/i.test(msg))
    return "You declined the request in your wallet. Nothing was sent.";
  if (/timed?\s*out|timeout/i.test(msg)) return "Your wallet took too long to answer. Try again.";
  return msg;
}

class SwapFailed extends Error {
  constructor() {
    super(SWAP_FAILED);
  }
}

/** Storage holds a payment or swaps this flow did not sign: it must be recovered first. */
class RecordElsewhere extends Error {
  constructor() {
    super("Another purchase from this wallet is not finished yet.");
  }
}

/** A fresh start was refused on the current clock (expired, uncovered or stale plan). */
class PlanNotStartable extends Error {
  readonly block: StartBlock;
  constructor(block: StartBlock) {
    super(startBlockMessage(block));
    this.block = block;
  }
}

/** A sent donation or receipt is still pending after the polling window; its record is kept. */
class TxPending extends Error {
  readonly sendError: string | null;
  constructor(sendError: string | null) {
    super("The transaction has not confirmed yet.");
    this.sendError = sendError;
  }
}

/** A donation quote read back from storage, only if it has what the receipt shows. */
function giveQuoteOf(d: unknown): GiveQuote | null {
  const q = d as GiveQuote | null;
  return q &&
    typeof q === "object" &&
    typeof q.amountUsdc === "number" &&
    typeof q.memo === "string" &&
    typeof q.charity?.name === "string" &&
    q.fee &&
    typeof q.fee === "object"
    ? q
    : null;
}

class QuoteExpired extends Error {
  constructor() {
    super("The payment quote expired before the wallet signed.");
  }
}

function SwapLinks({ sigs, note }: { sigs: string[]; note?: string }) {
  return (
    <p className="muted">
      {note}{" "}
      {sigs.map((s, i) => (
        <a key={s} href={explorer(s)} target="_blank" rel="noreferrer">
          swap {i + 1}{" "}
        </a>
      ))}
    </p>
  );
}

function GiveReceipt({
  quote,
  signature,
  swapSigs,
  onDone,
}: {
  quote: GiveQuote;
  signature: string;
  swapSigs: string[];
  onDone?: () => void;
}) {
  return (
    <div className="receipt">
      <h3>
        Sent{" "}
        {quote.asset === "SOL"
          ? `≈${(Number(quote.solLamports ?? 0) / 1e9).toFixed(4)} SOL (${quote.amountUsdc.toFixed(2)} USDC)`
          : `${quote.amountUsdc.toFixed(2)} USDC`}{" "}
        to {quote.charity.name}
      </h3>
      <p className="muted">
        Campaign: {quote.charity.campaign}.{" "}
        <a href={quote.charity.url} target="_blank" rel="noreferrer">
          The charity&apos;s page
        </a>
      </p>
      <p className="muted">
        On-chain reference: <code>{quote.memo}</code>
      </p>
      <p className="muted fee-line">{feeLine(quote.fee)}</p>
      {swapSigs.length > 0 && <SwapLinks sigs={swapSigs} />}
      <p>
        <a href={explorer(signature)} target="_blank" rel="noreferrer">
          Donation on Solscan
        </a>
      </p>
      {onDone && (
        <button type="button" onClick={onDone}>
          Done
        </button>
      )}
    </div>
  );
}

function Receipt({
  order,
  swapSigs,
  paySig,
  receiptSig,
  onDone,
}: {
  order: OrderStatus;
  swapSigs: string[];
  paySig?: string;
  receiptSig?: string;
  onDone?: () => void;
}) {
  return (
    <div className="receipt">
      <h3>
        {order.status === "completed"
          ? "Your card is ready"
          : order.status === "processing"
            ? "Paid. Waiting for the card..."
            : `Order ${order.status}`}
      </h3>
      <p className="muted">Order {order.order_id}</p>
      {order.deliveries.map((d) => (
        <div key={d.voucher_code ?? d.product_name ?? order.order_id} className="voucher">
          <p>{d.product_name ?? d.brand_name}</p>
          {d.voucher_code && (
            <p>
              Code: <code>{d.voucher_code}</code>
            </p>
          )}
          {d.pin && (
            <p>
              PIN: <code>{d.pin}</code>
            </p>
          )}
          {d.url && /^https:\/\//.test(d.url) && (
            <a href={d.url} target="_blank" rel="noreferrer">
              Redeem
            </a>
          )}
        </div>
      ))}
      {swapSigs.length > 0 && <SwapLinks sigs={swapSigs} />}
      {paySig && (
        <p className="muted">
          <a href={explorer(paySig)} target="_blank" rel="noreferrer">
            Payment on Solscan
          </a>
        </p>
      )}
      {receiptSig && (
        <p className="muted">
          <a href={explorer(receiptSig)} target="_blank" rel="noreferrer">
            Fee and receipt on Solscan
          </a>
        </p>
      )}
      <p className="muted">The code is also sent to your email. Keep it private.</p>
      {order.status !== "processing" && onDone && (
        <button type="button" onClick={onDone}>
          Buy something else
        </button>
      )}
    </div>
  );
}
