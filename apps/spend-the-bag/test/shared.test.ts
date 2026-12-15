import { isFigure } from "@long-tail/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getHoldingsCached,
  REFRESH_COOLDOWN_MS,
  resetHoldingsState,
  sharedLogForTests,
} from "../lib/server/holdings";
import { BudgetExceededError, CallBudget } from "../lib/server/rate-limit";

const A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const ENV = { COINGECKO_API_KEY: "k" };
const W1 = "11111111111111111111111111111112";
const W2 = "11111111111111111111111111111113";

function fakeFetch() {
  const seen: string[] = [];
  const fn = vi.fn(async (url: string | URL) => {
    const u = String(url);
    const json = (v: unknown) => new Response(JSON.stringify(v));
    if (u.includes("coingecko")) seen.push(u);
    if (u.includes("/onchain/wallets/")) {
      return json({
        data: {
          attributes: {
            balances: [
              {
                token_type: "spl",
                address: A,
                name: "Alpha",
                symbol: "ALP",
                decimals: "6",
                balance_raw: "10000000",
                price_usd: "3",
                total_reserve_in_usd: "5000000",
              },
            ],
          },
        },
      });
    }
    if (u.includes("token_price"))
      return json({ data: { attributes: { token_prices: { [A]: "3" } } } });
    if (u.includes("tokens/multi")) {
      return json({
        data: [
          {
            id: `solana_${A}`,
            type: "token",
            attributes: { address: A, name: "Alpha", symbol: "ALP" },
            relationships: { top_pools: { data: [{ id: "solana_P" }] } },
          },
        ],
        included: [
          { id: "solana_P", type: "pool", attributes: { address: "P", reserve_in_usd: "5000000" } },
        ],
      });
    }
    if (u.includes("exchange_rates")) {
      return json({
        rates: {
          usd: { name: "US Dollar", unit: "$", value: 100, type: "fiat" },
          eur: { name: "Euro", unit: "€", value: 90, type: "fiat" },
        },
      });
    }
    return new Response("not found", { status: 404 });
  });
  return { fetch: fn as unknown as typeof fetch, seen };
}

const rateCalls = (seen: string[]) => seen.filter((u) => u.includes("exchange_rates")).length;

beforeEach(() => resetHoldingsState());

describe("shared holdings client", () => {
  it("never exceeds the call budget under concurrent wallet reads", async () => {
    const { fetch, seen } = fakeFetch();
    const budget = new CallBudget(3);
    const owners = ["2", "3", "4", "5", "6"].map((n) => `1111111111111111111111111111111${n}`);
    const results = await Promise.allSettled(
      owners.map((o) => getHoldingsCached(o, "EUR", ENV, budget, Date.now(), { fetch })),
    );
    expect(seen.length).toBeLessThanOrEqual(3);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected.length).toBeGreaterThan(0);
    for (const r of rejected)
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(BudgetExceededError);
  });

  it("refetches cached rates on refresh after the freshness limit", async () => {
    const { fetch, seen } = fakeFetch();
    const budget = new CallBudget(300);
    const t = Date.now();
    await getHoldingsCached(W1, "EUR", ENV, budget, t, { fetch });
    expect(rateCalls(seen)).toBe(1);
    await getHoldingsCached(W1, "EUR", ENV, budget, t + 60_000, { fetch, refresh: true });
    expect(rateCalls(seen)).toBe(1); // still fresh: reused
    await getHoldingsCached(W1, "EUR", ENV, budget, t + 3 * 60_000, { fetch, refresh: true });
    expect(rateCalls(seen)).toBe(2);
  });

  it("keeps a cached figure's original citation after the shared log is trimmed", async () => {
    const { fetch } = fakeFetch();
    const budget = new CallBudget(300);
    const t = Date.now();
    await getHoldingsCached(W1, "EUR", ENV, budget, t, { fetch });
    const log = sharedLogForTests();
    if (!log) throw new Error("no shared log");
    for (let i = 0; i < 2_100; i++) {
      log.add({
        source: "coingecko",
        endpoint: "/noise",
        params: {},
        requestedAt: new Date().toISOString(),
        cacheHit: false,
      });
    }
    const res = await getHoldingsCached(W2, "EUR", ENV, budget, t + 1_000, { fetch });
    const value = res.rows[0]?.value;
    expect(value && isFigure(value)).toBe(true);
    if (!value || !isFigure(value)) return;
    const ids = new Set(res.callLog.map((e) => e.id));
    for (const s of value.sources) expect(ids.has(s.callId)).toBe(true);
    expect(res.callLog.some((e) => e.endpoint === "/exchange_rates")).toBe(true);
  });

  it("fails fast on a budget refusal instead of waiting out retry backoff", async () => {
    const { fetch } = fakeFetch();
    const budget = new CallBudget(1);
    const started = Date.now();
    await expect(
      getHoldingsCached(W1, "EUR", ENV, budget, started, { fetch }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(Date.now() - started).toBeLessThan(400);
  });

  it("keeps a successful request's result when another request exhausts the budget", async () => {
    const base = fakeFetch();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const gated = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes("coingecko")) await gate;
      return base.fetch(url, init);
    }) as unknown as typeof fetch;
    class Switch extends CallBudget {
      refuse = false;
      override hasRoom(): boolean {
        return true;
      }
      override reserve(now?: number): void {
        if (this.refuse) throw new BudgetExceededError();
        super.reserve(now);
      }
    }
    const budget = new Switch(300);
    const a = getHoldingsCached(W1, "EUR", ENV, budget, Date.now(), { fetch: gated });
    await new Promise((r) => setTimeout(r, 20)); // let A reach its gated CoinGecko calls
    budget.refuse = true;
    await expect(
      getHoldingsCached(W2, "USD", ENV, budget, Date.now(), { fetch: gated }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    budget.refuse = false;
    release();
    const res = await a;
    expect(res.owner).toBe(W1);
  });

  it("coalesces concurrent refresh requests and applies a refresh cooldown", async () => {
    // Holdings come from CoinGecko's wallet balances endpoint, one call per build. The client's
    // own cache (real time) can serve a later build, so the rebuild is seen as a new result object.
    const walletCalls = (f: typeof fetch) =>
      vi.mocked(f).mock.calls.filter((c) => String(c[0]).includes("/onchain/wallets/")).length;
    const { fetch } = fakeFetch();
    const budget = new CallBudget(300);
    const t = Date.now();
    const first = await Promise.all(
      [1, 2, 3].map(() => getHoldingsCached(W1, "EUR", ENV, budget, t, { fetch, refresh: true })),
    );
    expect(first[1]).toBe(first[0]);
    expect(first[2]).toBe(first[0]);
    expect(walletCalls(fetch)).toBe(1);
    const inside = await getHoldingsCached(W1, "EUR", ENV, budget, t + 5_000, {
      fetch,
      refresh: true,
    });
    expect(inside).toBe(first[0]); // inside the cooldown
    const after = await getHoldingsCached(W1, "EUR", ENV, budget, t + REFRESH_COOLDOWN_MS + 1, {
      fetch,
      refresh: true,
    });
    expect(after).not.toBe(first[0]); // past the cooldown: rebuilt
  });

  it("caps the shared log after every append", async () => {
    const { fetch } = fakeFetch();
    await getHoldingsCached(W1, "EUR", ENV, new CallBudget(300), Date.now(), { fetch });
    const log = sharedLogForTests();
    if (!log) throw new Error("no shared log");
    for (let i = 0; i < 5_000; i++) {
      log.add({
        source: "coingecko",
        endpoint: "/noise",
        params: {},
        requestedAt: new Date().toISOString(),
        cacheHit: true,
      });
      expect(log.entries.length).toBeLessThanOrEqual(2_000);
    }
  });
});
