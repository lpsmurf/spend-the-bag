import { associatedTokenAddress, USDC_MINT } from "@long-tail/core";
import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  base58,
  canStart,
  clearAttempt,
  clearPendingTx,
  clearSwaps,
  foreignRecord,
  hasPendingRecord,
  hasProgress,
  loadAttempt,
  loadPendingTx,
  loadSwaps,
  NO_PROGRESS,
  nextSwapStep,
  type PaymentAttempt,
  type PendingTx,
  resumeAt,
  type SwapRecord,
  saveAttempt,
  savePendingTx,
  saveSwaps,
  startBlock,
  startBlockMessage,
  txFinal,
} from "../lib/payflow";
import { PayError, paymentOutcome, swapOutcomes } from "../lib/server/pay";
import { type LockManagerLike, type WalletLock, withWalletLock } from "../lib/walletlock";

const OWNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const PAY_TO = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const SIG_A = "5".repeat(88);
const SIG_B = "4".repeat(88);
const env = { SOLANA_RPC_URL: "https://rpc.test" };

/** A transaction with a signature in `who`'s slot. */
function sign(base64: string, who: string, fill: number): string {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const idx = tx.message.staticAccountKeys.findIndex((k) => k.toBase58() === who);
  tx.signatures[idx] = new Uint8Array(64).fill(fill);
  return Buffer.from(tx.serialize()).toString("base64");
}

/** The USDC payment quoteOrder builds: `owner` pays the fee and moves USDC to `to`'s account. */
async function payment(owner: string, to: string, amount: bigint, extra?: TransactionInstruction) {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(amount, 1);
  data[9] = 6;
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }),
    new TransactionInstruction({
      programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
      keys: [
        {
          pubkey: new PublicKey(await associatedTokenAddress(owner, USDC_MINT)),
          isSigner: false,
          isWritable: true,
        },
        { pubkey: new PublicKey(USDC_MINT), isSigner: false, isWritable: false },
        {
          pubkey: new PublicKey(await associatedTokenAddress(to, USDC_MINT)),
          isSigner: false,
          isWritable: true,
        },
        { pubkey: new PublicKey(owner), isSigner: true, isWritable: false },
      ],
      data,
    }),
    ...(extra ? [extra] : []),
  ];
  const msg = new TransactionMessage({
    payerKey: new PublicKey(owner),
    recentBlockhash: BLOCKHASH,
    instructions: ixs,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
}

/** Web Locks with nothing else holding the name. */
const locks: LockManagerLike = { request: async (_n, _o, cb) => cb({}) };
const locked = (fn: (lock: WalletLock) => Promise<void>) => withWalletLock(OWNER, fn, { locks });

/** Takes OWNER's lock and keeps it until `release()`. */
async function heldLock(): Promise<{ token: WalletLock; release: () => void }> {
  let release!: () => void;
  const done = new Promise<void>((r) => {
    release = r;
  });
  return new Promise((resolve) => {
    void locked((token) => {
      resolve({ token, release });
      return done;
    });
  });
}

let unsigned: string;
let userSigned: string;
let settled: string;
let odd: string;
beforeAll(async () => {
  unsigned = await payment(OWNER, PAY_TO, 5_000_000n);
  // The wallet pays its own network fee: its signature is the transaction id.
  userSigned = sign(unsigned, OWNER, 7);
  settled = userSigned;
  // A payment with an instruction quoteOrder never adds.
  odd = sign(
    await payment(
      OWNER,
      PAY_TO,
      5_000_000n,
      new TransactionInstruction({
        programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
        keys: [],
        data: Buffer.from("x"),
      }),
    ),
    OWNER,
    7,
  );
});

/** RPC answering blockhash validity and one signature status. */
function chain(valid: boolean, status: unknown, calls: string[] = []) {
  return (async (_url: string | URL, init?: RequestInit) => {
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    calls.push(method);
    const json = (result: unknown) => new Response(JSON.stringify({ result }));
    if (method === "isBlockhashValid") return json({ value: valid });
    if (method === "getSignatureStatuses") return json({ value: [status] });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

describe("payment outcome by the wallet's own signature", () => {
  const sigOf = (b64: string) =>
    base58(
      VersionedTransaction.deserialize(Buffer.from(b64, "base64")).signatures[0] as Uint8Array,
    );

  it("is paid once the payment confirmed", async () => {
    const out = await paymentOutcome(
      { owner: OWNER, signedTx: userSigned },
      env,
      chain(true, { err: null, confirmationStatus: "confirmed" }),
    );
    expect(out).toEqual({ state: "paid", signature: sigOf(userSigned) });
  });

  it("stays unknown while the payment could still land", async () => {
    expect(
      await paymentOutcome({ owner: OWNER, signedTx: userSigned }, env, chain(true, null)),
    ).toEqual({ state: "unknown" });
  });

  it("is not paid once the blockhash expired with nothing on chain, or the payment failed", async () => {
    const calls: string[] = [];
    expect(
      await paymentOutcome({ owner: OWNER, signedTx: userSigned }, env, chain(false, null, calls)),
    ).toEqual({ state: "not_paid" });
    // Validity is read before the status, so a last-moment landing can't slip between them.
    expect(calls).toEqual(["isBlockhashValid", "getSignatureStatuses"]);
    expect(
      await paymentOutcome(
        { owner: OWNER, signedTx: userSigned },
        env,
        chain(true, { err: { InstructionError: [] } }),
      ),
    ).toEqual({ state: "not_paid", signature: sigOf(userSigned) });
  });

  it("refuses a payment from another wallet, an unsigned one, or one with extra instructions", async () => {
    await expect(
      paymentOutcome({ owner: PAY_TO, signedTx: userSigned }, env, chain(true, null)),
    ).rejects.toThrow(/not from your wallet/);
    await expect(
      paymentOutcome({ owner: OWNER, signedTx: unsigned }, env, chain(true, null)),
    ).rejects.toThrow(/did not sign/);
    await expect(
      paymentOutcome({ owner: OWNER, signedTx: odd }, env, chain(true, null)),
    ).rejects.toThrow(/unexpected instruction/);
  });
});

const attempt: PaymentAttempt = {
  owner: OWNER,
  orderId: "0b6f2c1e-6d7a-4c1b-9f0e-3a2b1c4d5e6f",
  orderToken: "token-123",
  signedTx: "AQID",
  amountUsdc: 5,
  swapSigs: [SIG_B],
};

describe("signed swap reconciliation", () => {
  function rpcMock(valid: boolean, status: unknown, calls: string[] = []) {
    return (async (_url: string | URL, init?: RequestInit) => {
      const { method } = JSON.parse(String(init?.body)) as { method: string };
      calls.push(method);
      const json = (result: unknown) => new Response(JSON.stringify({ result }));
      if (method === "isBlockhashValid") return json({ value: valid });
      if (method === "getSignatureStatuses") return json({ value: [status] });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
  }

  it("tells a swap that may still land from one that never can", async () => {
    const calls: string[] = [];
    expect(await swapOutcomes([settled], env, rpcMock(true, null, calls))).toEqual(["pending"]);
    expect(calls).toEqual(["isBlockhashValid", "getSignatureStatuses"]);
    expect(await swapOutcomes([settled], env, rpcMock(false, null))).toEqual(["expired"]);
    expect(
      await swapOutcomes(
        [settled],
        env,
        rpcMock(false, { err: null, confirmationStatus: "finalized" }),
      ),
    ).toEqual(["confirmed"]);
    expect(
      await swapOutcomes(
        [settled],
        env,
        rpcMock(false, { err: { x: 1 }, confirmationStatus: "confirmed" }),
      ),
    ).toEqual(["failed"]);
  });

  it("refuses an unsigned swap", async () => {
    await expect(swapOutcomes([unsigned], env, rpcMock(true, null))).rejects.toBeInstanceOf(
      PayError,
    );
  });

  it("never re-signs a swap whose outcome is unknown", () => {
    expect(nextSwapStep(["confirmed", "pending", "expired"])).toEqual({ kind: "wait" });
    expect(nextSwapStep(["confirmed", "expired"])).toEqual({ kind: "rebuild", indices: [1] });
    expect(nextSwapStep(["failed", "pending"])).toEqual({ kind: "wait" });
    expect(nextSwapStep(["failed", "confirmed"])).toEqual({ kind: "failed" });
    expect(nextSwapStep(["confirmed", "confirmed"])).toEqual({ kind: "done" });
    expect(nextSwapStep([])).toEqual({ kind: "wait" });
  });

  it("derives a transaction id in base58", () => {
    const bytes = new Uint8Array(32).map((_, i) => (i * 37) % 256);
    expect(base58(bytes)).toBe(new PublicKey(bytes).toBase58());
    expect(base58(new Uint8Array([0, 0, 1]))).toBe("112");
  });
});

describe("pay-flow resume point", () => {
  it("settles a pending payment before anything else, and never starts a fresh one over it", () => {
    const p = { swapSigs: [SIG_B], swapsConfirmed: true, attempt };
    expect(resumeAt(p, 1)).toBe("settle-payment");
    expect(canStart(p, false)).toBe(false);
    expect(canStart(p, true)).toBe(false);
  });

  it("resumes at the payment after confirmed swaps, never re-selling them", () => {
    const p = { swapSigs: [SIG_A, SIG_B], swapsConfirmed: true, attempt: null };
    expect(resumeAt(p, 2)).toBe("pay");
  });

  it("re-checks swaps already sent instead of signing them again", () => {
    expect(resumeAt({ swapSigs: [SIG_A], swapsConfirmed: false, attempt: null }, 1)).toBe(
      "confirm-swaps",
    );
    expect(resumeAt(NO_PROGRESS, 1)).toBe("swap");
    expect(resumeAt(NO_PROGRESS, 0)).toBe("pay");
  });

  it("lets plan expiry block only a fresh start", () => {
    expect(canStart(NO_PROGRESS, true)).toBe(false);
    expect(canStart(NO_PROGRESS, false)).toBe(true);
    const swapped = { swapSigs: [SIG_A], swapsConfirmed: true, attempt: null };
    expect(canStart(swapped, true)).toBe(true);
    expect(hasProgress(swapped)).toBe(true);
    expect(hasProgress(NO_PROGRESS)).toBe(false);
  });
});

describe("fresh-start gate on the current clock", () => {
  const T0 = 1_800_000_000_000;
  const plan = { expiresAt: T0 + 30_000, covered: true, balanceStale: false };

  it("refuses a click that lands after expiry, before the render timer catches up", () => {
    // Rendered while fresh: the button was enabled.
    expect(canStart(NO_PROGRESS, T0 + 29_000 >= plan.expiresAt)).toBe(true);
    // Clicked once the plan lapsed, with no re-render in between.
    expect(startBlock(NO_PROGRESS, plan, T0 + 29_999)).toBeNull();
    expect(startBlock(NO_PROGRESS, plan, T0 + 30_000)).toBe("expired");
    expect(startBlock(NO_PROGRESS, plan, T0 + 31_000)).toBe("expired");
  });

  it("refuses the first signature when the plan lapses between taking the lock and signing", () => {
    const atLock = T0 + 25_000;
    const atFirstSignature = T0 + 32_000; // after the swap or payment quote round trip
    expect(startBlock(NO_PROGRESS, plan, atLock)).toBeNull();
    expect(startBlock(NO_PROGRESS, plan, atFirstSignature)).toBe("expired");
    expect(startBlockMessage("expired")).toMatch(/nothing was signed or sent.*Refresh the quote/);
  });

  it("refuses an uncovered plan or one on a stale balance whatever the clock", () => {
    expect(startBlock(NO_PROGRESS, { ...plan, covered: false }, T0)).toBe("not_covered");
    expect(startBlock(NO_PROGRESS, { ...plan, balanceStale: true }, T0)).toBe("balance_stale");
    expect(startBlockMessage("balance_stale")).toMatch(/nothing was signed or sent/);
  });

  it("never blocks resuming swaps or a payment already signed on an expired plan", () => {
    const late = T0 + 600_000;
    const swapsSent = { swapSigs: [SIG_A], swapsConfirmed: false, attempt: null };
    const swapsDone = { swapSigs: [SIG_A], swapsConfirmed: true, attempt: null };
    const paying = { swapSigs: [SIG_B], swapsConfirmed: true, attempt };
    for (const p of [swapsSent, swapsDone, paying])
      expect(startBlock(p, { ...plan, balanceStale: true, covered: false }, late)).toBeNull();
    // Recovery without a plan is never gated.
    expect(startBlock(NO_PROGRESS, null, late)).toBeNull();
  });
});

describe("pending payment storage", () => {
  it("survives a reload per wallet and clears once settled", async () => {
    const m = new Map<string, string>();
    const store = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
    await locked(async (lock) => {
      saveAttempt(lock, store, attempt);
      expect(loadAttempt(store, OWNER)).toEqual(attempt);
      expect(loadAttempt(store, PAY_TO)).toBeNull();
      clearAttempt(lock, store, attempt);
      expect(loadAttempt(store, OWNER)).toBeNull();
    });
  });

  const memStore = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };

  it("keeps a paid payment and blocks new purchases until it is resolved", async () => {
    const store = memStore();
    const lock = await heldLock();
    expect(hasPendingRecord(store, OWNER)).toBe(false);
    expect(saveAttempt(lock.token, store, { ...attempt, paidSig: SIG_A, signedAt: 1 })).toBe(true);
    expect(loadAttempt(store, OWNER)).toEqual({ ...attempt, paidSig: SIG_A, signedAt: 1 });
    expect(hasPendingRecord(store, OWNER)).toBe(true);
    expect(
      canStart({ swapSigs: [], swapsConfirmed: true, attempt: loadAttempt(store, OWNER) }, false),
    ).toBe(false);
    clearAttempt(lock.token, store, attempt);
    lock.release();
    expect(hasPendingRecord(store, OWNER)).toBe(false);
  });

  it("keeps signed swaps across a reload until their outcomes are final", () => {
    const store = memStore();
    const r: SwapRecord = {
      owner: OWNER,
      swaps: [{ mint: PAY_TO, rawAmount: "100", signedTx: "AQID", signature: SIG_A }],
    };
    expect(saveSwaps(store, r)).toBe(true);
    expect(loadSwaps(store, OWNER)).toEqual(r);
    expect(loadSwaps(store, PAY_TO)).toBeNull();
    expect(hasPendingRecord(store, OWNER)).toBe(true);
    clearSwaps(store, OWNER);
    expect(hasPendingRecord(store, OWNER)).toBe(false);
  });

  it("reports a failed durable write so nothing is sent", async () => {
    const lock = await heldLock();
    const full = {
      ...memStore(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    // Some browsers drop writes silently; the read-back catches it.
    const dropping = { ...memStore(), setItem: () => {} };
    const r: SwapRecord = {
      owner: OWNER,
      swaps: [{ mint: PAY_TO, rawAmount: "1", signedTx: "AQID", signature: SIG_A }],
    };
    for (const s of [full, dropping, undefined]) {
      expect(saveAttempt(lock.token, s, attempt)).toBe(false);
      expect(saveSwaps(s, r)).toBe(false);
    }
    lock.release();
  });
});

describe("signed donation and receipt records", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  const donation: PendingTx = { owner: OWNER, kind: "give", signedTx: "AAAA", signature: SIG_A };

  it("stores a signed donation before it is sent and blocks a second one until it settles", async () => {
    const s = mem();
    await locked(async (lock) => {
      expect(savePendingTx(null, s, donation)).toBe(false); // never outside the lock
      expect(savePendingTx(lock, s, donation)).toBe(true);
      // A reload finds the exact bytes, and nothing new may start over them.
      expect(loadPendingTx(s, OWNER)).toEqual(donation);
      expect(hasPendingRecord(s, OWNER)).toBe(true);
      const second = { ...donation, signedTx: "BBBB", signature: SIG_B };
      expect(savePendingTx(lock, s, second)).toBe(false);
      expect(foreignRecord(s, OWNER, { attempt: null, signedSwaps: [] })).toBe(true);
      expect(foreignRecord(s, OWNER, { attempt: null, pendingTx: donation })).toBe(false);
      // Retry resumes reconciling it, never a fresh donation.
      const p = { ...NO_PROGRESS, swapsConfirmed: true, pendingTx: donation };
      expect(resumeAt(p, 0)).toBe("settle-tx");
      expect(hasProgress(p)).toBe(true);
      // Only a final outcome (confirmed, failed, expired and never landed) drops it.
      expect(txFinal("pending")).toBe(false);
      expect(["confirmed", "failed", "expired"].every((x) => txFinal(x as "expired"))).toBe(true);
      expect(clearPendingTx(lock, s, { owner: OWNER, signature: SIG_B })).toBe(false);
      expect(clearPendingTx(lock, s, donation)).toBe(true);
      expect(hasPendingRecord(s, OWNER)).toBe(false);
    });
  });

  it("keeps a gift card's receipt pending after the payment record is dropped", async () => {
    const s = mem();
    const attempt: PaymentAttempt = {
      owner: OWNER,
      orderId: "o1",
      orderToken: "token-123",
      signedTx: "PAY",
      amountUsdc: 5,
      swapSigs: [],
      receiptTx: "RCPT",
      receiptSig: SIG_B,
    };
    await locked(async (lock) => {
      expect(saveAttempt(lock, s, attempt)).toBe(true);
      // Receipt stored first, then the payment cleared: a reload still has the receipt to retry.
      const receipt: PendingTx = {
        owner: OWNER,
        kind: "receipt",
        signedTx: "RCPT",
        signature: SIG_B,
      };
      expect(savePendingTx(lock, s, receipt)).toBe(true);
      expect(clearAttempt(lock, s, attempt)).toBe(true);
      expect(loadPendingTx(s, OWNER)).toEqual(receipt);
      expect(hasPendingRecord(s, OWNER)).toBe(true);
    });
  });
});
