import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient, CoinGeckoError, ConfigError } from "../src/server";

// Synthetic test response: shape only, not a real price, never shown to a user.
const body = { data: { attributes: { token_prices: { MINT: "1.5" } } } };
const KEY = "test-key-not-real";

function client(fetchImpl: typeof fetch, now = () => new Date("2026-12-12T12:00:00Z")) {
  return new CoinGeckoClient({ apiKey: KEY, fetch: fetchImpl, now, sleep: async () => {} });
}

function okFetch() {
  return vi.fn(
    async () => new Response(JSON.stringify(body), { status: 200 }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

const endpoint = "/onchain/simple/networks/solana/token_price/{addresses}";

describe("CoinGeckoClient", () => {
  it("sends the key in a header, never in the URL, and logs the call", async () => {
    const f = okFetch();
    const c = client(f);
    const { ref } = await c.get(endpoint, { addresses: "A,B" });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://pro-api.coingecko.com/api/v3/onchain/simple/networks/solana/token_price/A,B",
    );
    expect(url).not.toContain(KEY);
    expect((init.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe(KEY);
    expect(ref).toMatchObject({ callId: c.log.entries[0]?.id, source: "coingecko", endpoint });
    expect(JSON.stringify(c.log)).not.toContain(KEY);
    expect(c.log.entries[0]).toMatchObject({
      status: 200,
      cacheHit: false,
      params: { addresses: "A,B" },
    });
  });

  it("serves repeats from cache within the TTL and keeps the original call ref", async () => {
    const f = okFetch();
    const c = client(f);
    const first = await c.get(endpoint, { addresses: "A" }, {}, 30_000);
    const second = await c.get(endpoint, { addresses: "A" }, {}, 30_000);
    expect(f).toHaveBeenCalledTimes(1);
    expect(second.ref).toEqual(first.ref);
    expect(c.log.entries[1]).toMatchObject({ cacheHit: true, reusedCallId: first.ref.callId });
  });

  it("includes the original call in a second client's log when a shared cache is hit", async () => {
    const f = okFetch();
    const cache = new Map();
    const make = () =>
      new CoinGeckoClient({
        apiKey: KEY,
        fetch: f,
        cache,
        now: () => new Date("2026-12-12T12:00:00Z"),
      });
    const a = make();
    const b = make();
    const first = await a.get(endpoint, { addresses: "A" }, {}, 30_000);
    const second = await b.get(endpoint, { addresses: "A" }, {}, 30_000);
    expect(f).toHaveBeenCalledTimes(1);
    expect(second.ref.callId).toBe(first.ref.callId);
    const logged = JSON.parse(JSON.stringify(b.log)) as { id: string; cacheHit: boolean }[];
    const original = logged.find((e) => e.id === second.ref.callId);
    expect(original).toMatchObject({
      cacheHit: false,
      status: 200,
      requestedAt: a.log.entries[0]?.requestedAt,
      respondedAt: a.log.entries[0]?.respondedAt,
    });
    expect(logged.some((e) => e.cacheHit)).toBe(true);
  });

  it("throws a config error naming the variable when the key is missing", () => {
    expect(() => CoinGeckoClient.fromEnv({})).toThrow(ConfigError);
    expect(() => CoinGeckoClient.fromEnv({})).toThrow(/COINGECKO_API_KEY/);
  });

  it("logs upstream errors without the key", async () => {
    const f = vi.fn(async () => new Response("nope", { status: 429 })) as unknown as typeof fetch;
    const c = client(f);
    await expect(c.get("/simple/price", {}, { ids: "bitcoin" })).rejects.toBeInstanceOf(
      CoinGeckoError,
    );
    expect(c.log.entries[0]).toMatchObject({ status: 429 });
    expect(JSON.stringify(c.log)).not.toContain(KEY);
  });

  it("redacts the key from network errors", async () => {
    const f = vi.fn(async () => {
      throw new Error(`socket closed for ${KEY}`);
    }) as unknown as typeof fetch;
    const c = client(f);
    await expect(c.get("/simple/price")).rejects.toThrow(/\[redacted\]/);
    expect(JSON.stringify(c.log)).not.toContain(KEY);
  });

  it("retries a 429 and succeeds, honouring Retry-After", async () => {
    const sleeps: number[] = [];
    let n = 0;
    const f = vi.fn(async () =>
      n++ === 0
        ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } })
        : new Response(JSON.stringify(body), { status: 200 }),
    ) as unknown as typeof fetch;
    const c = new CoinGeckoClient({
      apiKey: KEY,
      fetch: f,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const { ref } = await c.get("/simple/price");
    expect(sleeps).toEqual([2000]);
    expect(ref.callId).toBe(c.log.entries[1]?.id);
  });

  it("does not retry a 404", async () => {
    const f = vi.fn(async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    const c = client(f);
    await expect(c.get("/coins/{id}", { id: "x" })).rejects.toMatchObject({ status: 404 });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("waits when the per-minute budget is used up", async () => {
    let t = Date.parse("2026-12-12T12:00:00Z");
    const sleeps: number[] = [];
    const c = new CoinGeckoClient({
      apiKey: KEY,
      fetch: okFetch(),
      rpm: 2,
      now: () => new Date(t),
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    await c.get("/a");
    await c.get("/b");
    await c.get("/c");
    expect(sleeps).toEqual([60_000]);
  });
});
