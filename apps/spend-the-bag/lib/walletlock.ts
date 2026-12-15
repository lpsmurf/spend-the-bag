/**
 * One purchase per wallet at a time, across every tab of this browser (spec 001 US3). Two tabs
 * that each start a purchase must not both sign: the lock is held across signing, storing,
 * sending and settling, and a tab that cannot get it stops and recovers instead of waiting.
 *
 * Only Web Locks are used. A browser without them gets no purchase at all: no storage-based
 * stand-in can guarantee that two tabs never both run (a lease can lapse while a suspended tab
 * still holds it). Writes to the payment record take the `WalletLock` this hands out, so they can
 * only happen while it is held (lib/payflow.ts `saveAttempt`).
 */

/** Another tab holds this wallet's purchase lock. Nothing was signed. */
export class WalletBusy extends Error {
  constructor() {
    super(
      "Another tab is working on a purchase from this wallet. Finish it there; nothing was signed here.",
    );
  }
}

/** The browser has no Web Locks, so purchases in two tabs can't be kept apart. Nothing ran. */
export class NoWalletLocks extends Error {
  constructor() {
    super(
      "This browser can't safely run payments in multiple tabs; please update it. Nothing was signed.",
    );
  }
}

/** The subset of `navigator.locks` used here. */
export interface LockManagerLike {
  request<T>(
    name: string,
    options: { mode: "exclusive"; ifAvailable: true },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
}

export interface LockEnv {
  locks?: LockManagerLike | undefined;
}

/** Proof that this wallet's lock is held. Valid only until `withWalletLock` returns. */
export interface WalletLock {
  readonly owner: string;
}

const held = new WeakSet<WalletLock>();

/** True while `lock` is live and covers `owner`. */
export function holds(lock: WalletLock | null | undefined, owner: string): boolean {
  return !!lock && held.has(lock) && lock.owner === owner;
}

const lockName = (owner: string) => `spend-the-bag:wallet:${owner}`;

/** Runs `fn` holding this wallet's exclusive lock, or throws without running it. */
export async function withWalletLock<T>(
  owner: string,
  fn: (lock: WalletLock) => Promise<T>,
  env: LockEnv,
): Promise<T> {
  if (!env.locks) throw new NoWalletLocks();
  return env.locks.request(
    lockName(owner),
    { mode: "exclusive", ifAvailable: true },
    async (granted) => {
      if (!granted) throw new WalletBusy();
      const lock: WalletLock = Object.freeze({ owner });
      held.add(lock);
      try {
        return await fn(lock);
      } finally {
        held.delete(lock);
      }
    },
  );
}
