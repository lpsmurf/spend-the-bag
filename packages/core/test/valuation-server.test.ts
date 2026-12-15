import { describe, expect, it, vi } from "vitest";
import { type CallRef, classify, isFigure, missing, USDC_MINT } from "../src";
import { CoinGeckoClient, getTokenPrices, valueHoldings } from "../src/server";
import { MINT_A, MINT_B, MINT_C, MINT_D, routeFetch } from "./helpers";

// Synthetic: A deep pool, B thin pool, C dust, D unpriced.
const prices = {
  data: {
    attributes: {
      token_prices: {
        [MINT_A]: "2",
        [MINT_B]: "4",
        [MINT_C]: "0.001",
        [MINT_D]: null,
        [USDC_MINT]: "1",
      },
    },
  },
};
const multi = {
  data: [
    {
      id: `solana_${MINT_A}`,
      type: "token",
      attributes: { address: MINT_A, name: "Alpha", symbol: "A", image_url: "https://img/a.png" },
      relationships: { top_pools: { data: [{ id: "solana_P1" }, { id: "solana_P2" }] } },
    },
    {
      id: `solana_${MINT_B}`,
      type: "token",
      attributes: { address: MINT_B, name: "Beta", symbol: "B", image_url: "missing.png" },
      relationships: { top_pools: { data: [{ id: "solana_P3" }] } },
    },
  ],
  included: [
    { id: "solana_P1", type: "pool", attributes: { address: "P1", reserve_in_usd: "2000000" } },
    { id: "solana_P2", type: "pool", attributes: { address: "P2", reserve_in_usd: "10" } },
    { id: "solana_P3", type: "pool", attributes: { address: "P3", reserve_in_usd: "3000" } },
  ],
};

const holdings = [
  { mint: MINT_A, rawAmount: "20000000", decimals: 6, program: "spl-token" as const }, // 20 × $2
  { mint: MINT_B, rawAmount: "10000", decimals: 3, program: "spl-token" as const }, // 10 × $4
  { mint: MINT_C, rawAmount: "100", decimals: 0, program: "token-2022" as const }, // $0.10
  { mint: MINT_D, rawAmount: "5", decimals: 0, program: "spl-token" as const },
];

function client(fetch: typeof globalThis.fetch) {
  return new CoinGeckoClient({ apiKey: "k", fetch, sleep: async () => {} });
}

/** Calls to the on-chain endpoints; the simple token_price fallback runs only for gaps. */
const onchain = (f: ReturnType<typeof routeFetch>) =>
  f.mock.calls.filter((c: unknown[]) => String(c[0]).includes("/onchain/")).length;

describe("getTokenPrices", () => {
  it("falls back to /simple/token_price when the on-chain price is null", async () => {
    const f = routeFetch({
      "/onchain/": { data: { attributes: { token_prices: { [MINT_A]: "2", [MINT_D]: null } } } },
      "/simple/token_price/solana": { [MINT_D]: { usd: 0.9997 } },
    });
    const out = await getTokenPrices(client(f), [MINT_A, MINT_D]);
    expect(out.get(MINT_A)).toMatchObject({ kind: "figure", value: 2 });
    expect(out.get(MINT_D)).toMatchObject({ kind: "figure", value: 0.9997, unit: "USD" });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("batches mints and never turns a missing price into zero", async () => {
    const f = routeFetch({ token_price: prices });
    const out = await getTokenPrices(client(f), [MINT_A, MINT_D, MINT_A]);
    expect(onchain(f)).toBe(1);
    expect(out.get(MINT_A)).toMatchObject({ kind: "figure", value: 2, unit: "USD" });
    expect(out.get(MINT_D)).toMatchObject({ kind: "missing", reason: "no_price" });
  });

  it("splits more than 100 mints into batches", async () => {
    const f = routeFetch({ token_price: prices });
    const many = Array.from({ length: 150 }, (_, i) => `M${i}`);
    await getTokenPrices(client(f), many);
    expect(onchain(f)).toBe(2);
  });

  it("marks a failed batch as upstream_error", async () => {
    const f = routeFetch({ token_price: new Response("", { status: 500 }) });
    const out = await getTokenPrices(client(f), [MINT_A]);
    expect(out.get(MINT_A)).toMatchObject({ kind: "missing", reason: "upstream_error" });
  });
});

describe("malformed 200 responses", () => {
  const cases: [string, unknown][] = [
    ["null", null],
    ["an array", []],
    ["no attributes", { data: {} }],
    ["token_prices as an array", { data: { attributes: { token_prices: [] } } }],
  ];
  it.each(cases)("prices: %s becomes upstream_error, not a throw", async (_, body) => {
    const f = routeFetch({ token_price: body });
    const out = await getTokenPrices(client(f), [MINT_A, MINT_B]);
    for (const m of [MINT_A, MINT_B]) {
      expect(out.get(m)).toMatchObject({ kind: "missing", reason: "upstream_error" });
    }
  });

  const badValues: [string, unknown][] = [
    ["boolean", true],
    ["array", [5]],
    ["object", { price: 5 }],
    ["NaN string", "NaN"],
    ["non-numeric string", "abc"],
    ["whitespace string", "  "],
  ];
  it.each(badValues)("prices: a %s value is upstream_error for that mint only", async (_, bad) => {
    const body = { data: { attributes: { token_prices: { [MINT_A]: bad, [MINT_B]: "3" } } } };
    const out = await getTokenPrices(client(routeFetch({ token_price: body })), [MINT_A, MINT_B]);
    expect(out.get(MINT_A)).toMatchObject({ kind: "missing", reason: "upstream_error" });
    expect(out.get(MINT_B)).toMatchObject({ kind: "figure", value: 3 });
  });

  const multiCases: [string, unknown][] = [
    ["null", null],
    ["data not an array", { data: {} }],
    ["included not an array", { data: [], included: {} }],
    ["token without attributes", { data: [null] }],
    [
      "top_pools.data not an array",
      { data: [{ attributes: { address: MINT_A }, relationships: { top_pools: { data: {} } } }] },
    ],
  ];
  it.each(multiCases)("tokens/multi: %s fails the batch, valuation continues", async (_, body) => {
    const f = routeFetch({ token_price: prices, "tokens/multi": body });
    const out = await valueHoldings(client(f), [holdings[0] as (typeof holdings)[0]]);
    expect(out[0]?.spotUsd).toMatchObject({ kind: "figure", value: 40 });
    expect(out[0]?.liquidityUsd).toMatchObject({ kind: "missing", reason: "upstream_error" });
  });
});

describe("valueHoldings", () => {
  it("values two holdings of the same mint separately", async () => {
    const f = routeFetch({ token_price: prices, "tokens/multi": multi });
    const base = { mint: MINT_A, decimals: 0, program: "spl-token" as const };
    const out = await valueHoldings(client(f), [
      { ...base, rawAmount: "1" },
      { ...base, rawAmount: "10" },
    ]);
    const spots = out.map((h) => (isFigure(h.spotUsd) ? h.spotUsd.value : null));
    expect(spots.sort()).toEqual([2, 20]);
  });

  it("classes holdings with at most two CoinGecko calls and sourced figures", async () => {
    const f = routeFetch({ token_price: prices, "tokens/multi": multi });
    const c = client(f);
    const out = await valueHoldings(c, holdings);
    expect(onchain(f)).toBe(2);

    const by = Object.fromEntries(out.map((h) => [h.mint, h]));
    expect(by[MINT_A]?.class).toBe("spendable");
    expect(by[MINT_A]?.name).toBe("Alpha");
    expect(by[MINT_B]?.class).toBe("thin");
    expect(by[MINT_B]?.imageUrl).toBeUndefined();
    expect(by[MINT_C]?.class).toBe("dust");
    expect(by[MINT_D]?.class).toBe("not_tradeable");

    const a = by[MINT_A];
    expect(a && isFigure(a.liquidityUsd) && a.liquidityUsd.value).toBe(2_000_000);
    expect(a && isFigure(a.exitUsd) && a.exitUsd.sources.map((s) => s.endpoint)).toEqual([
      "/onchain/simple/networks/solana/token_price/{addresses}",
      "/onchain/networks/solana/tokens/multi/{addresses}",
    ]);
    expect(out.map((h) => h.mint)).toEqual([MINT_A, MINT_B, MINT_C, MINT_D]);

    // The tokens/multi call only asked for holdings above the dust limit.
    const multiUrl = String(
      f.mock.calls.find((c: unknown[]) => String(c[0]).includes("tokens/multi"))?.[0],
    );
    expect(multiUrl).toContain(MINT_A);
    expect(multiUrl).not.toContain(MINT_C);
  });

  it("uses a Jupiter quote for the exit value when asked", async () => {
    const f = routeFetch({
      token_price: prices,
      "tokens/multi": multi,
      "/quote": {
        inAmount: "20000000",
        outAmount: "39500000",
        otherAmountThreshold: "39100000",
        priceImpactPct: "0.01",
      },
    });
    const out = await valueHoldings(client(f), [holdings[0] as (typeof holdings)[0]], {
      withQuote: true,
      jupiter: { fetch: f },
    });
    const exit = out[0]?.exitUsd;
    expect(exit && isFigure(exit) && exit.value).toBeCloseTo(39.5);
    expect(exit && isFigure(exit) && exit.sources.some((s) => s.source === "jupiter")).toBe(true);
  });

  it("looks up a price when the wallet row's price is Missing, USDC included", async () => {
    const f = routeFetch({
      token_price: prices,
      "tokens/multi": multi,
      "/quote": {
        inAmount: "20000000",
        outAmount: "39500000",
        otherAmountThreshold: "39100000",
        priceImpactPct: "0.01",
      },
    });
    const nope = missing("no_price", [], "wallet row had no price");
    const out = await valueHoldings(
      client(f),
      [
        { ...(holdings[0] as (typeof holdings)[0]), priceUsd: nope },
        { mint: USDC_MINT, rawAmount: "1000000", decimals: 6, priceUsd: nope },
      ],
      { withQuote: true, jupiter: { fetch: f } },
    );
    const a = out.find((h) => h.mint === MINT_A);
    expect(a && isFigure(a.spotUsd) && a.spotUsd.value).toBe(40);
    expect(a && isFigure(a.exitUsd) && a.exitUsd.value).toBeCloseTo(39.5);
  });

  it("never prices a holding whose amount is unknown", async () => {
    const f = routeFetch({ token_price: prices, "tokens/multi": multi });
    const out = await valueHoldings(client(f), [
      {
        mint: MINT_A,
        rawAmount: "1000000",
        decimals: 0,
        amountUnavailable: true,
        priceUsd: missing("no_price"),
      },
    ]);
    expect(out[0]?.spotUsd).toMatchObject({ kind: "missing" });
    expect(f).not.toHaveBeenCalled();
  });

  describe("Jupiter failures with withQuote", () => {
    const one = [holdings[0] as (typeof holdings)[0]];
    const base = { token_price: prices, "tokens/multi": multi };
    const run = async (quote: (url: string) => Promise<Response> | Response) => {
      const inner = routeFetch(base);
      const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/quote") ? quote(String(input)) : inner(input, init),
      ) as unknown as typeof fetch;
      const out = await valueHoldings(client(inner), one, {
        withQuote: true,
        jupiter: { fetch: f },
      });
      return out[0]?.exitUsd;
    };
    const reason = (m: unknown) =>
      m && !isFigure(m as never) ? (m as { reason: string }).reason : null;

    it.each([429, 503])("HTTP %i is upstream_error, not no_market", async (status) => {
      expect(reason(await run(() => new Response("busy", { status })))).toBe("upstream_error");
    });

    it("a network error is upstream_error", async () => {
      expect(
        reason(
          await run(() => {
            throw new TypeError("fetch failed");
          }),
        ),
      ).toBe("upstream_error");
    });

    const good = {
      inAmount: "1000",
      outAmount: "500",
      otherAmountThreshold: "495",
      priceImpactPct: "0",
    };
    it.each([
      ["null", null],
      ["absent", undefined],
      ["abc", "abc"],
      ["1.5", "1.5"],
      ["negative", "-5"],
    ])("a %s outAmount is upstream_error, never 0 or NaN", async (_n, outAmount) => {
      const body = JSON.stringify({ ...good, outAmount });
      expect(reason(await run(() => new Response(body, { status: 200 })))).toBe("upstream_error");
    });

    it.each(["inAmount", "otherAmountThreshold"])("a null %s is upstream_error", async (k) => {
      const body = JSON.stringify({ ...good, [k]: null });
      expect(reason(await run(() => new Response(body, { status: 200 })))).toBe("upstream_error");
    });

    it("a genuine no-route answer is no_market", async () => {
      const body = JSON.stringify({
        error: "Could not find any route",
        errorCode: "COULD_NOT_FIND_ANY_ROUTE",
      });
      expect(reason(await run(() => new Response(body, { status: 400 })))).toBe("no_market");
    });
  });
});

describe("valueHoldings: unknown is not zero", () => {
  const one = [holdings[0] as (typeof holdings)[0]];
  const nullReserve = (reserve: unknown) => ({
    data: [
      {
        id: `solana_${MINT_A}`,
        type: "token",
        attributes: { address: MINT_A },
        relationships: { top_pools: { data: [{ id: "solana_P1" }] } },
      },
    ],
    included: [
      { id: "solana_P1", type: "pool", attributes: { address: "P1", reserve_in_usd: reserve } },
    ],
  });

  it.each([null, "", "abc"])("treats reserve %j as missing, not thin", async (reserve) => {
    const f = routeFetch({ token_price: prices, "tokens/multi": nullReserve(reserve) });
    const [v] = await valueHoldings(client(f), one);
    expect(v?.liquidityUsd.kind).toBe("missing");
    expect(v?.exitUsd.kind).toBe("missing");
    expect(v?.class).not.toBe("thin");
  });

  it("reports upstream_error, not 'no market', when tokens/multi keeps failing", async () => {
    const f = routeFetch({
      token_price: prices,
      "tokens/multi": new Response("", { status: 503 }),
    });
    const [v] = await valueHoldings(client(f), one);
    expect(v?.liquidityUsd).toMatchObject({ kind: "missing", reason: "upstream_error" });
    expect(v?.exitUsd).toMatchObject({ kind: "missing", reason: "upstream_error" });
    expect(v?.reason).toContain("unavailable");
    expect(v?.reason).not.toContain("No market");
  });

  it("classify says unavailable for an upstream_error exit", () => {
    const m = { kind: "missing" as const, reason: "upstream_error" as const, sources: [] };
    expect(classify(40, undefined, {}, m).reason).toContain("unavailable");
  });

  it("merges the balance's RPC call into the derived figures and their asOf", async () => {
    const rpcRef: CallRef = {
      callId: "rpc-1",
      source: "solana-rpc",
      endpoint: "getTokenAccountsByOwner",
      asOf: "2000-01-01T00:00:00.000Z",
    };
    const f = routeFetch({ token_price: prices, "tokens/multi": multi });
    const [v] = await valueHoldings(client(f), [
      { ...(one[0] as (typeof one)[0]), balanceRefs: [rpcRef] },
    ]);
    const spot = v?.spotUsd;
    expect(spot && isFigure(spot) && spot.sources.some((r) => r.callId === "rpc-1")).toBe(true);
    expect(spot && isFigure(spot) && spot.asOf).toBe(rpcRef.asOf);
    const exit = v?.exitUsd;
    expect(exit && isFigure(exit) && exit.asOf).toBe(rpcRef.asOf);
  });

  it("marks derived figures stale when the balance read is old", async () => {
    const rpcRef: CallRef = {
      callId: "rpc-old",
      source: "solana-rpc",
      endpoint: "getTokenAccountsByOwner",
      asOf: new Date(Date.now() - 10 * 60_000).toISOString(),
    };
    const f = routeFetch({ token_price: prices, "tokens/multi": multi });
    const [v] = await valueHoldings(client(f), [
      { ...(one[0] as (typeof one)[0]), balanceRefs: [rpcRef] },
    ]);
    expect(v?.spotUsd).toMatchObject({ kind: "figure", stale: true });
    expect(v?.exitUsd).toMatchObject({ kind: "figure", stale: true });
  });

  it("keeps the USDC upstream_error reason when only the USDC batch fails", async () => {
    let calls = 0;
    const f = routeFetch({
      token_price: () => (++calls === 1 ? prices : new Response("", { status: 500 })),
      "tokens/multi": multi,
    });
    // MINT_A priced from the first batch; force USDC into its own failing batch.
    const many = Array.from({ length: 99 }, (_, i) => `M${i}`);
    const hs = [one[0], ...many.map((m) => ({ ...(one[0] as (typeof one)[0]), mint: m }))];
    const out = await valueHoldings(client(f), hs as typeof one, {
      withQuote: true,
      jupiter: { fetch: routeFetch({}) },
    });
    const a = out.find((v) => v.mint === MINT_A);
    expect(a?.exitUsd).toMatchObject({ kind: "missing", reason: "upstream_error" });
  });
});

describe("case-sensitive mint matching", () => {
  const LOWER = MINT_A.toLowerCase();
  it("does not hand one mint's price to a case-variant mint", async () => {
    const f = routeFetch({
      token_price: { data: { attributes: { token_prices: { [MINT_A]: "2" } } } },
    });
    const out = await getTokenPrices(client(f), [MINT_A, LOWER]);
    expect(out.get(MINT_A)).toMatchObject({ kind: "figure", value: 2 });
    expect(out.get(LOWER)).toMatchObject({ kind: "missing", reason: "no_price" });
  });

  it("maps a lowercased response key back when unambiguous", async () => {
    const f = routeFetch({
      token_price: { data: { attributes: { token_prices: { [LOWER]: "3" } } } },
    });
    const out = await getTokenPrices(client(f), [MINT_A]);
    expect(out.get(MINT_A)).toMatchObject({ kind: "figure", value: 3 });
  });

  it("keeps pool data on the exact mint only", async () => {
    const f = routeFetch({ token_price: prices, "tokens/multi": multi });
    const { getTokenMarkets } = await import("../src/server");
    const out = await getTokenMarkets(client(f), [MINT_A, LOWER]);
    expect(out.get(MINT_A)?.topPoolReserveUsd).toBe(2000000);
    expect(out.has(LOWER)).toBe(false);
  });
});
