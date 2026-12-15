import { describe, expect, it } from "vitest";
import { readCatalog } from "../lib/catalog";
import {
  clearAttempt,
  foreignRecord,
  hasPendingRecord,
  loadAttempt,
  loadSwaps,
  type PaymentAttempt,
  reloadAttempt,
  type SignedSwap,
  saveAttempt,
  saveSwaps,
} from "../lib/payflow";
import {
  holds,
  type LockManagerLike,
  NoWalletLocks,
  WalletBusy,
  type WalletLock,
  withWalletLock,
} from "../lib/walletlock";

const OWNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

/** One localStorage shared by every "tab" of the browser. */
function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

/** Web Locks with `ifAvailable`: a held name grants `null` instead of waiting. */
function fakeLocks(): LockManagerLike {
  const held = new Set<string>();
  return {
    async request(name, _opts, cb) {
      if (held.has(name)) return cb(null);
      held.add(name);
      try {
        return await cb({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((r) => {
    release = r;
  });
  return { done, release };
}

const payment = (signedTx: string): PaymentAttempt => ({
  owner: OWNER,
  orderId: "o1",
  orderToken: "token-123",
  signedTx,
  amountUsdc: 5,
  swapSigs: [],
});
const swap = (signature: string): SignedSwap => ({
  mint: OWNER,
  rawAmount: "1",
  signedTx: `tx-${signature}`,
  signature,
});

/** Runs `fn` holding OWNER's lock, as one tab would. */
const locked = <T>(fn: (lock: WalletLock) => T, locks = fakeLocks()) =>
  withWalletLock(OWNER, async (lock) => fn(lock), { locks });

describe("one purchase per wallet across tabs", () => {
  it("refuses a second tab while the first holds the wallet", async () => {
    const env = { locks: fakeLocks() };
    const a = deferred();
    let bRan = false;
    const tabA = withWalletLock(OWNER, () => a.done, env);
    await new Promise((r) => setTimeout(r, 0));
    await expect(
      withWalletLock(
        OWNER,
        async () => {
          bRan = true;
        },
        env,
      ),
    ).rejects.toBeInstanceOf(WalletBusy);
    expect(bRan).toBe(false);
    // Another wallet is not blocked.
    await expect(withWalletLock("other", async () => 1, env)).resolves.toBe(1);
    a.release();
    await tabA;
    // Released at the end: the next purchase can start.
    await expect(withWalletLock(OWNER, async () => 2, env)).resolves.toBe(2);
  });

  it("lets only one of two concurrent callers run", async () => {
    const env = { locks: fakeLocks() };
    const gate = deferred();
    const ran: string[] = [];
    const results = await Promise.allSettled(
      ["a", "b"].map((tab) =>
        withWalletLock(
          OWNER,
          async () => {
            ran.push(tab);
            await gate.done;
          },
          env,
        ).finally(() => gate.release()),
      ),
    );
    expect(ran).toHaveLength(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(WalletBusy);
  });

  it("releases the lock when the purchase throws", async () => {
    const env = { locks: fakeLocks() };
    await expect(
      withWalletLock(
        OWNER,
        async () => {
          throw new Error("boom");
        },
        env,
      ),
    ).rejects.toThrow("boom");
    await expect(withWalletLock(OWNER, async () => 1, env)).resolves.toBe(1);
  });

  it("refuses to run any purchase without Web Locks, even with storage", async () => {
    let ran = false;
    const run = async () => {
      ran = true;
    };
    await expect(withWalletLock(OWNER, run, {})).rejects.toBeInstanceOf(NoWalletLocks);
    await expect(withWalletLock(OWNER, run, { locks: undefined })).rejects.toThrow(
      /can't safely run payments in multiple tabs; please update it/,
    );
    expect(ran).toBe(false);
  });

  it("hands out a lock that is valid only while held, and only for its wallet", async () => {
    let kept: WalletLock | null = null;
    await locked((lock) => {
      kept = lock;
      expect(holds(lock, OWNER)).toBe(true);
      expect(holds(lock, "other")).toBe(false);
    });
    expect(holds(kept, OWNER)).toBe(false);
    expect(holds({ owner: OWNER }, OWNER)).toBe(false);
  });
});

describe("payment record writes need the lock", () => {
  it("rejects saving or clearing a payment outside the lock", async () => {
    const store = memStore();
    expect(saveAttempt(null, store, payment("A"))).toBe(false);
    expect(saveAttempt({ owner: OWNER }, store, payment("A"))).toBe(false);
    expect(loadAttempt(store, OWNER)).toBeNull();
    // A lock kept past its release is no longer valid.
    let stale: WalletLock | null = null;
    await locked((lock) => {
      stale = lock;
      expect(saveAttempt(lock, store, payment("A"))).toBe(true);
    });
    expect(saveAttempt(stale, store, { ...payment("A"), paidSig: "sig" }, "update")).toBe(false);
    expect(clearAttempt(stale, store, payment("A"))).toBe(false);
    expect(loadAttempt(store, OWNER)?.paidSig).toBeUndefined();
    // Another wallet's lock does not cover this one.
    await withWalletLock(
      "other",
      async (lock) => {
        expect(clearAttempt(lock, store, payment("A"))).toBe(false);
      },
      { locks: fakeLocks() },
    );
    expect(loadAttempt(store, OWNER)?.signedTx).toBe("A");
  });
});

describe("re-check of stored records before signing", () => {
  it("never lets a second tab overwrite a pending payment", async () => {
    const store = memStore();
    await locked((lock) => {
      // Tab A sent its payment and lost the answer: its record stays pending.
      expect(saveAttempt(lock, store, payment("A"))).toBe(true);
      // Tab B, opened before A started, has no progress of its own.
      expect(foreignRecord(store, OWNER, { attempt: null, signedSwaps: [] })).toBe(true);
      expect(saveAttempt(lock, store, payment("B"))).toBe(false);
      expect(saveAttempt(lock, store, payment("B"), "update")).toBe(false);
      expect(loadAttempt(store, OWNER)?.signedTx).toBe("A");
      // Tab A itself may keep updating its own record (e.g. marking it paid).
      expect(foreignRecord(store, OWNER, { attempt: payment("A") })).toBe(false);
      expect(saveAttempt(lock, store, { ...payment("A"), paidSig: "sig" }, "update")).toBe(true);
    });
  });

  it("never lets a stale tab settle over a newer payment another tab stored", async () => {
    const store = memStore();
    // Tab A stored payment X, lost the answer and kept X in memory ("Check again" on screen).
    await locked((lock) => void saveAttempt(lock, store, payment("X")));
    const tabA = payment("X");
    // Tab B settled X, then started payment Y and released the lock with Y unresolved.
    await locked((lock) => {
      expect(clearAttempt(lock, store, payment("X"))).toBe(true);
      expect(saveAttempt(lock, store, payment("Y"))).toBe(true);
    });
    // Tab A presses "Check again": inside the lock it re-reads storage first.
    await locked((lock) => {
      expect(reloadAttempt(store, tabA)).toBeNull();
      expect(foreignRecord(store, OWNER, { attempt: tabA })).toBe(true);
      // Even if it went on, it could neither drop nor overwrite Y.
      expect(clearAttempt(lock, store, tabA)).toBe(false);
      expect(saveAttempt(lock, store, { ...tabA, paidSig: "sig" }, "update")).toBe(false);
      expect(saveAttempt(lock, store, tabA)).toBe(false);
    });
    expect(loadAttempt(store, OWNER)?.signedTx).toBe("Y");
    expect(hasPendingRecord(store, OWNER)).toBe(true);
  });

  it("does not bring back a payment another tab already settled", async () => {
    const store = memStore();
    await locked((lock) => void saveAttempt(lock, store, payment("X")));
    await locked((lock) => void clearAttempt(lock, store, payment("X")));
    await locked((lock) => {
      expect(reloadAttempt(store, payment("X"))).toBeNull();
      expect(saveAttempt(lock, store, { ...payment("X"), paidSig: "sig" }, "update")).toBe(false);
    });
    expect(loadAttempt(store, OWNER)).toBeNull();
  });

  it("never lets a second tab overwrite pending swaps", () => {
    const store = memStore();
    expect(saveSwaps(store, { owner: OWNER, swaps: [swap("a1")] })).toBe(true);
    expect(foreignRecord(store, OWNER, { attempt: null })).toBe(true);
    expect(foreignRecord(store, OWNER, { attempt: null, signedSwaps: [swap("b1")] })).toBe(true);
    expect(saveSwaps(store, { owner: OWNER, swaps: [swap("b1")] })).toBe(false);
    expect(saveSwaps(store, { owner: OWNER, swaps: [swap("b1")] }, [swap("b0")])).toBe(false);
    expect(loadSwaps(store, OWNER)?.swaps.map((s) => s.signature)).toEqual(["a1"]);
    // The tab that owns them may replace an expired swap with a fresh one.
    expect(foreignRecord(store, OWNER, { attempt: null, signedSwaps: [swap("a1")] })).toBe(false);
    expect(saveSwaps(store, { owner: OWNER, swaps: [swap("a2")] }, [swap("a1")])).toBe(true);
  });

  it("finds nothing foreign in empty storage", () => {
    expect(foreignRecord(memStore(), OWNER, { attempt: null })).toBe(false);
  });
});

describe("catalog answer", () => {
  const products = [
    { id: "p", kind: "gift_card", brand: "B", countries: ["US"], currency: "USD", options: [] },
  ];

  it("keeps a well-formed catalog", () => {
    expect(readCatalog(true, { live: true, products })).toEqual({ live: true, products });
  });

  it("never stores a provider outage as a catalog", () => {
    // What /api/catalog returns while the card provider is down.
    expect(readCatalog(false, { error: "The card provider is not answering right now." })).toBe(
      null,
    );
    expect(readCatalog(true, { error: "x" })).toBeNull();
    expect(readCatalog(true, null)).toBeNull();
    expect(readCatalog(true, { live: true, products: "x" })).toBeNull();
    expect(readCatalog(true, { live: true, products: [{ id: "p" }] })).toBeNull();
  });
});
