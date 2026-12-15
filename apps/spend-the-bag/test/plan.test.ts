import { isFigure } from "@long-tail/core";
import { BALANCE_MAX_AGE_MS } from "@long-tail/core/server";
import { describe, expect, it, vi } from "vitest";
import { demoCatalog } from "../lib/catalog";
import { createRequestGuard, isExpired, planSale, QUOTE_TTL_MS, quotesExpireAt } from "../lib/plan";
import { buildGivePlan, buildPlan, PlanError } from "../lib/server/plan";

describe("planSale", () => {
  const inputs = [
    { mint: "S", rawAmount: "1000", decimals: 0, class: "spendable" as const, exitUsd: 6 },
    { mint: "L", rawAmount: "1000000", decimals: 6, class: "spendable" as const, exitUsd: 20 },
    { mint: "T", rawAmount: "5", decimals: 0, class: "thin" as const, exitUsd: 50 },
    { mint: "D", rawAmount: "5", decimals: 0, class: "dust" as const, exitUsd: 0.1 },
  ];

  it("sells the largest spendable token first, partially when enough", () => {
    const p = planSale(inputs, 10, 0);
    expect(p.legs).toHaveLength(1);
    expect(p.legs[0]).toMatchObject({ mint: "L", rawAmount: "500001" });
    expect(p.shortfallUsd).toBe(0);
  });

  it("adds tokens until the target plus buffer is covered", () => {
    const p = planSale(inputs, 24, 0.03);
    expect(p.legs.map((l) => l.mint)).toEqual(["L", "S"]);
    expect(p.estUsd).toBeGreaterThanOrEqual(24 * 1.03 - 1e-9);
  });

  it("never uses thin or dust tokens and reports the shortfall", () => {
    const p = planSale(inputs, 100, 0);
    expect(p.legs.map((l) => l.mint)).toEqual(["L", "S"]);
    expect(p.shortfallUsd).toBeCloseTo(74);
  });
});

describe("planSale precision", () => {
  it("sizes a small sale exactly out of a huge holding", () => {
    const p = planSale(
      [{ mint: "H", rawAmount: "100000000000000", decimals: 6, class: "spendable", exitUsd: 1e8 }],
      10,
      0.03,
    );
    // $10.30 of $100m = 10.3e6 units out of 1e14 (+1 unit of rounding), not a $100 sale.
    expect(Number(p.legs[0]?.rawAmount)).toBeGreaterThanOrEqual(10_300_000);
    expect(Number(p.legs[0]?.rawAmount)).toBeLessThanOrEqual(10_300_002);
    expect(p.estUsd).toBeCloseTo(10.3, 4);
  });
});

describe("quote expiry", () => {
  it("expires once the quote lifetime has passed", () => {
    const exp = 1_000_000 + QUOTE_TTL_MS;
    expect(isExpired(exp, 1_000_000)).toBe(false);
    expect(isExpired(exp, exp - 1)).toBe(false);
    expect(isExpired(exp, exp)).toBe(true);
  });
});

describe("quotesExpireAt", () => {
  it("uses the earliest quote fetch time", () => {
    expect(quotesExpireAt([5_000, 1_000, 3_000])).toBe(1_000 + QUOTE_TTL_MS);
    expect(quotesExpireAt([])).toBeNull();
  });
});

describe("createRequestGuard", () => {
  it("only the latest request is current and older ones are aborted", () => {
    const g = createRequestGuard();
    const a = g.begin();
    const b = g.begin();
    expect(a.signal.aborted).toBe(true);
    expect(g.isCurrent(a.id)).toBe(false);
    expect(g.isCurrent(b.id)).toBe(true);
    g.cancel();
    expect(b.signal.aborted).toBe(true);
    expect(g.isCurrent(b.id)).toBe(false);
  });
});

describe("demoCatalog", () => {
  it("filters by country and always offers the global eSIM", async () => {
    const es = await demoCatalog.list("es");
    expect(es.some((p) => p.brand === "Amazon" && p.currency === "EUR")).toBe(true);
    expect((await demoCatalog.list("KE")).map((p) => p.kind)).toEqual(["esim"]);
    expect(demoCatalog.live).toBe(false);
  });
});

const A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const OWNER = "11111111111111111111111111111111";
const WSOL = "So11111111111111111111111111111111111111112";

// Synthetic shapes routed by URL or RPC method.
interface FakeOpts {
  /** Token accounts as [mint, raw amount]; every token has 6 decimals and a $0.5 price. */
  accounts?: [string, string][];
  /** Mints whose Jupiter quote fails. */
  noRoute?: string[];
  /** Mints whose Jupiter quote fails with this HTTP status (outage). */
  outage?: { mints: string[]; status: number };
  /** Quote output as a fraction of the input (default 0.5 USDC per token). */
  rate?: number;
  /** otherAmountThreshold as a fraction of outAmount. */
  minFactor?: number;
  /** USDC price per token_price call, in order; the last one repeats (default "1"). */
  usdcPrices?: string[];
  /** Native SOL balance answered to getBalance, priced at $150 (absent: the call fails). */
  solLamports?: number;
}

function fakeFetch(o: FakeOpts = {}) {
  const accounts = o.accounts ?? [[A, "100000000"]];
  const rate = o.rate ?? 0.5;
  const usdcPrices = o.usdcPrices ?? ["1"];
  let priceCalls = 0;
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = String(init?.body ?? "");
    const json = (v: unknown) => new Response(JSON.stringify(v));
    if (body.includes("getAccountInfo")) return json({ result: { value: { lamports: 1 } } });
    if (body.includes("getBalance")) {
      if (o.solLamports === undefined) return new Response("no", { status: 500 });
      return json({ result: { value: o.solLamports } });
    }
    if (body.includes("getTokenAccountsByOwner")) {
      return json({
        result: {
          value: body.includes("TokenzQd")
            ? []
            : accounts.map(([mint, amount]) => ({
                account: {
                  data: {
                    parsed: { info: { mint, tokenAmount: { amount, decimals: 6 } } },
                  },
                },
              })),
        },
      });
    }
    if (u.includes("token_price")) {
      const usdcPrice = usdcPrices[Math.min(priceCalls++, usdcPrices.length - 1)];
      return json({
        data: {
          attributes: {
            token_prices: {
              ...Object.fromEntries(accounts.map(([m]) => [m, "0.5"])),
              ...(o.solLamports !== undefined ? { [WSOL]: "150" } : {}),
              [USDC]: usdcPrice,
            },
          },
        },
      });
    }
    if (u.includes("tokens/multi")) {
      return json({
        data: [...accounts.map(([m]) => m), ...(o.solLamports !== undefined ? [WSOL] : [])].map(
          (mint) => ({
            id: `solana_${mint}`,
            type: "token",
            attributes: { address: mint, symbol: "ALP" },
            relationships: { top_pools: { data: [{ id: "solana_P" }] } },
          }),
        ),
        included: [
          { id: "solana_P", type: "pool", attributes: { address: "P", reserve_in_usd: "9000000" } },
        ],
      });
    }
    if (u.includes("exchange_rates")) {
      return json({
        rates: {
          usd: { name: "", unit: "", value: 100, type: "fiat" },
          eur: { name: "", unit: "", value: 90, type: "fiat" },
        },
      });
    }
    if (u.includes("/quote")) {
      const sp = new URL(u).searchParams;
      if (o.noRoute?.includes(sp.get("inputMint") ?? ""))
        return new Response('{"errorCode":"COULD_NOT_FIND_ANY_ROUTE"}', { status: 400 });
      if (o.outage?.mints.includes(sp.get("inputMint") ?? ""))
        return new Response("busy", { status: o.outage.status });
      const amount = Number(sp.get("amount"));
      // SOL outputs are lamports (9 decimals) at the mocked $150/SOL, not USDC base units.
      const toSol = sp.get("outputMint") === WSOL;
      const out = toSol ? Math.floor((amount * rate * 20) / 3) : Math.floor(amount * rate);
      return json({
        inAmount: String(amount),
        outAmount: String(out),
        otherAmountThreshold: String(Math.floor(out * (o.minFactor ?? 0.99))),
        priceImpactPct: "0",
      });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

const env = { COINGECKO_API_KEY: "k", SOLANA_RPC_URL: "https://rpc.test" };

describe("buildPlan", () => {
  it("sells native SOL above the fee reserve when the wallet holds no tokens", async () => {
    const plan = await buildPlan(
      {
        owner: OWNER,
        productId: "demo-amazon-eur",
        denomination: 10,
        currency: "EUR",
        country: "ES",
      },
      env,
      fakeFetch({ accounts: [], solLamports: 1_000_000_000, rate: 0.15 }),
    );
    expect(plan.covered).toBe(true);
    expect(plan.legs).toHaveLength(1);
    expect(plan.legs[0]?.mint).toBe(WSOL);
    // Never more than the balance minus the 0.01 SOL reserve.
    expect(BigInt(plan.legs[0]?.rawAmount ?? "0")).toBeLessThanOrEqual(990_000_000n);
  });

  it("leaves SOL out when the wallet holds no more than the fee reserve", async () => {
    const plan = await buildPlan(
      {
        owner: OWNER,
        productId: "demo-amazon-eur",
        denomination: 10,
        currency: "EUR",
        country: "ES",
      },
      env,
      fakeFetch({ accounts: [], solLamports: 10_000_000, rate: 0.15 }),
    );
    expect(plan.covered).toBe(false);
    expect(plan.legs).toHaveLength(0);
  });

  it("prices a €10 card in USDC and plans a covered sale", async () => {
    const plan = await buildPlan(
      {
        owner: OWNER,
        productId: "demo-amazon-eur",
        denomination: 10,
        currency: "EUR",
        country: "ES",
      },
      env,
      fakeFetch(),
    );
    expect(plan.livePrice).toBe(false);
    expect(isFigure(plan.needUsdc) && plan.needUsdc.value).toBeCloseTo(11.111, 2); // 10 € × 100/90
    expect(plan.legs).toHaveLength(1);
    expect(plan.covered).toBe(true);
    expect(plan.callLog.some((e) => e.source === "jupiter")).toBe(true);
  });

  it("reports a shortfall when the wallet cannot cover the card", async () => {
    const plan = await buildPlan(
      {
        owner: OWNER,
        productId: "demo-amazon-eur",
        denomination: 50,
        currency: "EUR",
        country: "ES",
      },
      env,
      fakeFetch(),
    );
    expect(plan.covered).toBe(false);
    expect(isFigure(plan.shortfallLocal) && plan.shortfallLocal.value).toBeGreaterThan(0);
  });

  it("uses USDC already held before selling anything", async () => {
    const plan = await buildPlan(
      {
        owner: OWNER,
        productId: "demo-amazon-eur",
        denomination: 10,
        currency: "EUR",
        country: "ES",
      },
      env,
      fakeFetch({
        accounts: [
          [A, "100000000"],
          [USDC, "20000000"],
        ],
      }),
    );
    expect(isFigure(plan.usdcHeld) && plan.usdcHeld.value).toBe(20);
    expect(plan.legs).toHaveLength(0);
    expect(plan.covered).toBe(true);
    expect(plan.payable).toBe(false);
  });

  it("rejects a product from another country", async () => {
    await expect(
      buildPlan(
        {
          owner: OWNER,
          productId: "demo-mtn-ngn",
          denomination: 1000,
          currency: "EUR",
          country: "ES",
        },
        env,
        fakeFetch(),
      ),
    ).rejects.toBeInstanceOf(PlanError);
  });

  const args = {
    owner: OWNER,
    productId: "demo-amazon-eur",
    denomination: 10,
    currency: "EUR",
    country: "ES",
  };
  const B = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

  it("does not call a quote covered when it misses the 3% buffer", async () => {
    // Price is 11.11 USDC; a quote that returns exactly the price is below price x 1.03.
    const plan = await buildPlan(
      args,
      env,
      fakeFetch({ accounts: [[A, "12000000"]], rate: 0.5, minFactor: 0.99 }),
    );
    // 12 tokens x 0.5 = 6 USDC at most: short, and the shortfall counts the buffer.
    expect(plan.covered).toBe(false);
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.value).toBeLessThan(6);
    expect(isFigure(plan.shortfallLocal) && plan.shortfallLocal.value).toBeGreaterThan(4.9);
  });

  it("covers the buffered price by resizing the sale when quotes come in low", async () => {
    const plan = await buildPlan(args, env, fakeFetch({ minFactor: 0.95 }));
    expect(plan.covered).toBe(true);
    const need = isFigure(plan.needUsdc) ? plan.needUsdc.value : 0;
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.value).toBeGreaterThanOrEqual(
      need * 1.03,
    );
  });

  it("falls back to another holding when the largest has no route", async () => {
    const plan = await buildPlan(
      args,
      env,
      fakeFetch({
        accounts: [
          [A, "100000000"],
          [B, "60000000"],
        ],
        noRoute: [A],
      }),
    );
    expect(plan.covered).toBe(true);
    expect(plan.legs.map((l) => l.mint)).toEqual([B]);
  });

  it("credits USDC already in the wallet and sells nothing for a USDC-only wallet", async () => {
    const f = fakeFetch({ accounts: [[USDC, "100000000"]] });
    const plan = await buildPlan(args, env, f);
    expect(plan.covered).toBe(true);
    expect(plan.legs).toHaveLength(0);
    expect(plan.quotesUnavailable).toBe(false);
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.value).toBeCloseTo(100, 5);
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.sources.length).toBeGreaterThan(0);
  });

  it("credits held USDC by its token amount, not via two different USDC prices", async () => {
    // Goal 11.11 x 1.03 = 11.44 USDC. 11.40 USDC held: short by 0.04 USDC. Valuing it at the
    // batched $1.01 and dividing by the first $1.00 would credit 11.514 and sell nothing.
    const plan = await buildPlan(
      args,
      env,
      fakeFetch({
        accounts: [
          [USDC, "11400000"],
          [A, "100000000"],
        ],
        usdcPrices: ["1", "1.01"],
      }),
    );
    expect(plan.legs.map((l) => l.mint)).toEqual([A]);
    expect(plan.covered).toBe(true);
    const need = isFigure(plan.needUsdc) ? plan.needUsdc.value : 0;
    const quoted = plan.legs.reduce((t, l) => t + (isFigure(l.minUsdc) ? l.minUsdc.value : 0), 0);
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.value).toBeCloseTo(11.4 + quoted, 6);
    expect(quoted).toBeGreaterThanOrEqual(need * 1.03 - 11.4 - 1e-9);
    expect(
      isFigure(plan.coveredUsdc) && plan.coveredUsdc.sources.some((s) => s.source === "solana-rpc"),
    ).toBe(true);
  });

  it("sells only the remainder when USDC covers part of the price", async () => {
    // Price 11.11 x 1.03 = 11.44 USDC; 5 USDC held, so about 6.44 must come from the sale.
    const plan = await buildPlan(
      args,
      env,
      fakeFetch({
        accounts: [
          [USDC, "5000000"],
          [A, "100000000"],
        ],
      }),
    );
    expect(plan.covered).toBe(true);
    const sold = plan.legs.reduce((t, l) => t + l.amount, 0);
    expect(sold).toBeLessThan(15); // ~13 tokens at 0.5, not the ~23 a full sale needs
    expect(sold).toBeGreaterThan(10);
    const need = isFigure(plan.needUsdc) ? plan.needUsdc.value : 0;
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.value).toBeGreaterThanOrEqual(
      need * 1.03,
    );
  });

  it("keeps going past four no-route holdings to one that has a route", async () => {
    const ms = ["C", "D", "E", "F", "G"].map((c) => c.repeat(44));
    const plan = await buildPlan(
      args,
      env,
      fakeFetch({
        accounts: [
          ...ms.map((m, i) => [m, String(100_000_000 - i * 10_000_000)] as [string, string]),
          [B, "50000000"],
        ],
        noRoute: ms,
      }),
    );
    expect(plan.covered).toBe(true);
    expect(plan.legs.map((l) => l.mint)).toEqual([B]);
  });

  it("reports planning incomplete, never a shortfall, when the quote budget runs out", async () => {
    const ms = "CDEFGHIJKLMNOPQ".split("").map((c) => c.repeat(44));
    const plan = await buildPlan(
      args,
      env,
      fakeFetch({
        accounts: [
          ...ms.map((m, i) => [m, String(200_000_000 - i * 10_000_000)] as [string, string]),
          [B, "50000000"],
        ],
        noRoute: ms,
      }),
    );
    expect(plan.quotesUnavailable).toBe(true);
    expect(plan.covered).toBe(false);
    expect(isFigure(plan.shortfallLocal)).toBe(false);
  });

  it.each([429, 500])(
    "reports unknown coverage, not a shortfall, on a Jupiter %i",
    async (status) => {
      const plan = await buildPlan(args, env, fakeFetch({ outage: { mints: [A], status } }));
      expect(plan.quotesUnavailable).toBe(true);
      expect(plan.covered).toBe(false);
      expect(isFigure(plan.shortfallLocal)).toBe(false);
      expect(plan.legs[0]?.minUsdc).toMatchObject({ reason: "upstream_error" });
    },
  );

  it("returns a quote expiry in the future", async () => {
    const before = Date.now();
    const plan = await buildPlan(args, env, fakeFetch());
    expect(plan.expiresAt).toBeGreaterThanOrEqual(before + QUOTE_TTL_MS);
  });

  it("expires at the earliest quote, not after slow later quoting", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t0 = 1_800_000_000_000;
      vi.setSystemTime(t0);
      const inner = fakeFetch({
        accounts: [
          [A, "12000000"],
          [B, "12000000"],
        ],
      });
      // Each Jupiter quote takes 10 s, so the second leg is quoted 10 s after the first.
      const started: number[] = [];
      const slow = vi.fn(async (url: string | URL, init?: RequestInit) => {
        const isQuote = String(url).includes("/quote");
        if (isQuote) started.push(Date.now());
        const res = await inner(url, init);
        if (isQuote) vi.setSystemTime(Date.now() + 10_000);
        return res;
      }) as unknown as typeof fetch;
      const plan = await buildPlan(args, env, slow);
      expect(plan.legs).toHaveLength(2);
      expect(plan.covered).toBe(true);
      // The two plan legs are the last two quotes; the plan expires 30 s after the first of them.
      const [first, second] = started.slice(-2) as [number, number];
      expect(second - first).toBe(10_000);
      expect(plan.expiresAt).toBe(first + QUOTE_TTL_MS);
      // A fresh TTL after planning finished would have been 20 s later than the earliest quote.
      expect(plan.expiresAt).toBeLessThan(Date.now() + QUOTE_TTL_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  /** Fetch whose first call after the wallet RPC read advances the clock by `delayMs`. */
  function slowAfterBalance(inner: typeof fetch, delayMs: number) {
    let balanceAt: number | null = null;
    let delayed = false;
    const f = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const isRpc = String(init?.body ?? "").includes("getTokenAccountsByOwner");
      if (!isRpc && balanceAt !== null && !delayed) {
        delayed = true;
        vi.setSystemTime(Date.now() + delayMs);
      }
      const res = await inner(url, init);
      if (isRpc && balanceAt === null) balanceAt = Date.now();
      return res;
    }) as unknown as typeof fetch;
    return { f, balanceAt: () => balanceAt ?? Number.NaN };
  }

  it("does not confirm coverage from a USDC balance that went stale during valuation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_800_000_000_000);
      // 20 USDC covers the 11.44 USDC goal, but valuation takes 61 s after the balance read.
      const slow = slowAfterBalance(fakeFetch({ accounts: [[USDC, "20000000"]] }), 61_000);
      const plan = await buildPlan(args, env, slow.f);
      expect(plan.legs).toHaveLength(0);
      expect(plan.balanceStale).toBe(true);
      expect(plan.covered).toBe(false);
      expect(plan.quotesUnavailable).toBe(false);
      expect(plan.shortfallLocal).toMatchObject({ kind: "missing", reason: "stale" });
      expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.stale).toBe(true);
      expect(plan.expiresAt).toBeLessThanOrEqual(slow.balanceAt() + BALANCE_MAX_AGE_MS);
      expect(plan.expiresAt).toBeLessThanOrEqual(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps the plan expiry at the USDC balance's freshness deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_800_000_000_000);
      // 40 s of valuation: still fresh, but a fresh 30 s quote TTL would outlive the balance.
      const slow = slowAfterBalance(fakeFetch({ accounts: [[USDC, "20000000"]] }), 40_000);
      const plan = await buildPlan(args, env, slow.f);
      expect(plan.balanceStale).toBe(false);
      expect(plan.covered).toBe(true);
      expect(plan.expiresAt).toBe(slow.balanceAt() + BALANCE_MAX_AGE_MS);
      expect(plan.expiresAt).toBeLessThan(Date.now() + QUOTE_TTL_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not confirm coverage from a sold token's balance that went stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_800_000_000_000);
      // No USDC: 100 tokens cover the card, but valuation takes 61 s after the balance read, so
      // the (fresh) quotes may be selling tokens that already left the wallet.
      const slow = slowAfterBalance(fakeFetch({ accounts: [[A, "100000000"]] }), 61_000);
      const plan = await buildPlan(args, env, slow.f);
      expect(plan.legs).toHaveLength(1);
      expect(plan.legs[0]?.minUsdc).toMatchObject({ kind: "figure" });
      expect(plan.balanceStale).toBe(true);
      expect(plan.covered).toBe(false);
      expect(plan.quotesUnavailable).toBe(false);
      expect(plan.shortfallLocal).toMatchObject({ kind: "missing", reason: "stale" });
      // The token balance's RPC call is a source of the coverage figure.
      expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.stale).toBe(true);
      expect(isFigure(plan.coveredUsdc) && Date.parse(plan.coveredUsdc.asOf)).toBe(
        slow.balanceAt(),
      );
      expect(plan.expiresAt).toBeLessThanOrEqual(slow.balanceAt() + BALANCE_MAX_AGE_MS);
      expect(plan.expiresAt).toBeLessThanOrEqual(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps the plan expiry at a sold token balance's freshness deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_800_000_000_000);
      const slow = slowAfterBalance(fakeFetch({ accounts: [[A, "100000000"]] }), 40_000);
      const plan = await buildPlan(args, env, slow.f);
      expect(plan.balanceStale).toBe(false);
      expect(plan.covered).toBe(true);
      expect(plan.expiresAt).toBe(slow.balanceAt() + BALANCE_MAX_AGE_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not call a plan covered when quoting outlived the quotes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_800_000_000_000);
      // Quotes match the estimate, so one sale quote settles the plan.
      const inner = fakeFetch({ accounts: [[A, "100000000"]], minFactor: 1 });
      // The sale quote (a part of the holding; valuation quotes all of it) takes 31 s: past its
      // 30 s lifetime before the plan is returned, while the balance (31 s old) is still fresh.
      const slow = vi.fn(async (url: string | URL, init?: RequestInit) => {
        const res = await inner(url, init);
        const u = String(url);
        if (u.includes("/quote") && new URL(u).searchParams.get("amount") !== "100000000")
          vi.setSystemTime(Date.now() + 31_000);
        return res;
      }) as unknown as typeof fetch;
      const plan = await buildPlan(args, env, slow);
      expect(plan.legs).toHaveLength(1);
      expect(plan.balanceStale).toBe(false);
      expect(plan.quotesUnavailable).toBe(false);
      expect(plan.expiresAt).toBeLessThanOrEqual(Date.now());
      expect(isExpired(plan.expiresAt)).toBe(true);
      expect(plan.covered).toBe(false);
      expect(plan.shortfallLocal).toMatchObject({ kind: "missing", reason: "stale" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("service fee and Give in the plan", () => {
  const FEE_WALLET = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";

  it("covers the gift card price plus the fee", async () => {
    const plan = await buildPlan(
      {
        owner: OWNER,
        productId: "demo-amazon-eur",
        denomination: 10,
        currency: "EUR",
        country: "ES",
      },
      { ...env, FEE_WALLET },
      fakeFetch(),
    );
    const need = isFigure(plan.needUsdc) ? plan.needUsdc.value : 0;
    expect(plan.fee.bps).toBe(500);
    expect(plan.fee.usdc).toBeCloseTo(need * 0.05, 5);
    expect(plan.covered).toBe(true);
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.value).toBeGreaterThanOrEqual(
      (need + plan.fee.usdc) * 1.03,
    );
  });

  it("plans a donation: exact amount to the charity, fee on top, registry only", async () => {
    const plan = await buildGivePlan(
      { owner: OWNER, charityId: "serbs-for-serbs-baric", amountUsdc: 10, currency: "USD" },
      { ...env, FEE_WALLET },
      fakeFetch(),
    );
    expect(plan.kind).toBe("give");
    expect(plan.amountUsdc).toBe(10);
    expect(plan.fee).toEqual({ bps: 150, usdc: 0.15, wallet: FEE_WALLET });
    expect(plan.covered).toBe(true);
    expect(isFigure(plan.coveredUsdc) && plan.coveredUsdc.value).toBeGreaterThanOrEqual(
      10.15 * 1.03,
    );
    const noFee = await buildGivePlan(
      { owner: OWNER, charityId: "serbs-for-serbs-baric", amountUsdc: 10, currency: "USD" },
      env,
      fakeFetch(),
    );
    expect(noFee.fee).toEqual({ bps: 0, usdc: 0, wallet: null });
    await expect(
      buildGivePlan(
        { owner: OWNER, charityId: FEE_WALLET, amountUsdc: 10, currency: "USD" },
        env,
        fakeFetch(),
      ),
    ).rejects.toBeInstanceOf(PlanError);
    await expect(
      buildGivePlan(
        { owner: OWNER, charityId: "serbs-for-serbs-baric", amountUsdc: 500, currency: "USD" },
        env,
        fakeFetch(),
      ),
    ).rejects.toThrow(/whole cents/);
  });

  it("plans a SOL donation: every leg swaps straight into SOL, fee paid in SOL", async () => {
    // 0.01 SOL held: below what the gift needs, so swaps are planned (not the SOL-held path).
    const plan = await buildGivePlan(
      { owner: OWNER, charityId: "world-aid-network", amountUsdc: 10, currency: "USD" },
      { ...env, FEE_WALLET },
      fakeFetch({ solLamports: 10_000_000 }),
    );
    expect(plan.kind).toBe("give");
    expect(plan.asset).toBe("SOL");
    // $10 at $150/SOL -> 66,666,666 lamports.
    expect(plan.solLamports).toBe("66666666");
    expect(plan.fee.paidIn).toBe("SOL");
    expect(plan.legs.length).toBeGreaterThan(0);
    for (const leg of plan.legs) {
      expect(leg.outputMint).toBe(WSOL);
      expect(leg.mode).toBe("ExactIn");
    }
    expect(plan.covered).toBe(true);
  });

  it("plans no swaps when the wallet already holds enough SOL", async () => {
    const plan = await buildGivePlan(
      { owner: OWNER, charityId: "rainforest-foundation", amountUsdc: 10, currency: "USD" },
      { ...env, FEE_WALLET },
      // 0.5 SOL = $75 at the mocked price: covers 0.0667 SOL + fee + reserve.
      fakeFetch({ solLamports: 500_000_000 }),
    );
    expect(plan.asset).toBe("SOL");
    expect(plan.legs).toEqual([]);
    expect(plan.covered).toBe(true);
    expect(plan.solLamports).toBe("66666666");
  });

  it("never plans more sale legs than /api/swap will sign", async () => {
    // Ten $1 tokens for a $10 gift need more than MAX_LEGS swaps: the plan keeps the largest
    // legs and reports the rest as uncovered instead of failing at signing time.
    const accounts = Array.from({ length: 10 }, (_, i) => [
      `Mint${i}xxxxxxxxxxxxxxxxxxxxxxxx`,
      "2000000",
    ]) as [string, string][];
    const plan = await buildGivePlan(
      { owner: OWNER, charityId: "serbs-for-serbs-baric", amountUsdc: 10, currency: "USD" },
      { ...env, FEE_WALLET },
      fakeFetch({ accounts }),
    );
    expect(plan.legs.length).toBeLessThanOrEqual(6);
    expect(plan.legs.length).toBeGreaterThan(0);
    expect(plan.covered).toBe(false);
    expect(isFigure(plan.shortfallLocal)).toBe(true);
  });
});
