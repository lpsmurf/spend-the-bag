import "server-only";

/**
 * Hackathon-budget limits. Everything here lives in the memory of ONE serverless instance, so a
 * burst spread over many instances is not capped globally. Cross-instance limits would need shared
 * storage (Vercel KV / Upstash Redis), which is out of scope and adds paid infrastructure.
 */

const hits = new Map<string, number[]>();

/** Sliding-window limiter per client key (IP or wallet). */
export function allow(key: string, limit = 20, windowMs = 60_000, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5_000)
    for (const [k, v] of hits) if ((v.at(-1) ?? 0) <= now - windowMs) hits.delete(k);
  return true;
}

/** Aggregate per-instance budget of upstream (paid) calls per window. */
export class CallBudget {
  readonly #sent: number[] = [];
  constructor(
    readonly limit: number,
    readonly windowMs = 60_000,
  ) {}

  #trim(now: number) {
    while (this.#sent.length > 0 && (this.#sent[0] ?? 0) <= now - this.windowMs) this.#sent.shift();
  }

  /** True while there is room for another wallet read. */
  hasRoom(now = Date.now()): boolean {
    this.#trim(now);
    return this.#sent.length < this.limit;
  }

  /** Reserve a slot for one upstream call, or throw BudgetExceededError when none is left. */
  reserve(now = Date.now()): void {
    this.#trim(now);
    if (this.#sent.length >= this.limit) throw new BudgetExceededError();
    this.#sent.push(now);
  }
}

/** Thrown when this instance has used its upstream-call budget for the minute. */
export class BudgetExceededError extends Error {
  constructor() {
    super("Upstream call budget exhausted.");
    this.name = "BudgetExceededError";
  }
}

/** CoinGecko calls one instance may make per minute (plan allows 500; leave headroom). */
export const UPSTREAM_CALLS_PER_MINUTE = 300;
export const upstreamBudget = new CallBudget(UPSTREAM_CALLS_PER_MINUTE);
