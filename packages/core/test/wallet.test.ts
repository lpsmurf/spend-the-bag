import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { isFigure, WRAPPED_SOL_MINT } from "../src";
import {
  CoinGeckoClient,
  getWalletBalances,
  InvalidAddressError,
  WALLET_BALANCES_MAX_PAGES,
} from "../src/server";

// Hand-written schema example, not a recorded response (see the file's _note).
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../contracts/coingecko/wallet-balances.schema-example.json", import.meta.url),
    "utf8",
  ),
) as { body: { data: { attributes: { balances: Record<string, unknown>[] } } } };
const rows = fixture.body.data.attributes.balances;
const OWNER = "11111111111111111111111111111111";
const KEY = "test-key-not-real";

function page(balances: unknown[]) {
  return new Response(JSON.stringify({ data: { attributes: { balances } } }));
}

function client(fetchImpl: typeof fetch) {
  return new CoinGeckoClient({
    apiKey: KEY,
    fetch: fetchImpl,
    now: () => new Date("2026-12-12T12:00:00Z"),
    sleep: async () => {},
  });
}

describe("getWalletBalances", () => {
  it("maps balances to holdings with raw bigint amounts and this call as source", async () => {
    const f = vi.fn(async () => page(rows)) as unknown as typeof fetch;
    const c = client(f);
    const { holdings, truncated } = await getWalletBalances(c, OWNER);
    expect(truncated).toBe(false);
    const sol = holdings.find((h) => h.mint === WRAPPED_SOL_MINT);
    expect(sol).toMatchObject({ rawAmount: "250000000", decimals: 9, symbol: "SOL" });
    expect(sol?.priceUsd && isFigure(sol.priceUsd) && sol.priceUsd.value).toBe(100);
    expect(sol?.reserveUsd && isFigure(sol.reserveUsd) && sol.reserveUsd.value).toBe(40_000_000);
    const ref = sol?.balanceRefs?.[0];
    expect(ref).toMatchObject({
      source: "coingecko",
      endpoint: "/onchain/wallets/{address}/balances",
      asOf: "2026-12-12T12:00:00.000Z",
    });
    expect(c.log.entries[0]?.params).toMatchObject({ networks: "solana", page: "1" });
  });

  it("maps a null price or reserve to Missing, never 0", async () => {
    const c = client(vi.fn(async () => page(rows)) as unknown as typeof fetch);
    const { holdings } = await getWalletBalances(c, OWNER);
    const nope = holdings.find((h) => h.symbol === "NOPE");
    expect(nope?.priceUsd).toMatchObject({ kind: "missing", reason: "no_price" });
    expect(nope?.reserveUsd).toMatchObject({ kind: "missing", reason: "no_market" });
  });

  it("uses balance_raw and decimals when balance is null", async () => {
    const c = client(vi.fn(async () => page(rows)) as unknown as typeof fetch);
    const { holdings } = await getWalletBalances(c, OWNER);
    const exd = holdings.find((h) => h.symbol === "EXD");
    expect(exd).toMatchObject({ rawAmount: "5500000", decimals: 6 });
  });

  it.each([null, "", "abc", "1.5", -1, 1.5, 256, "256", 309, "309", "-1"])(
    "never reads decimals %j as 0: the amount and value are Missing",
    async (decimals) => {
      const bad = { ...rows[1], decimals, balance_raw: "1000000", balance: null };
      const c = client(vi.fn(async () => page([bad])) as unknown as typeof fetch);
      const { holdings } = await getWalletBalances(c, OWNER);
      expect(holdings).toHaveLength(1);
      expect(holdings[0]?.amountUnavailable).toBe(true);
      expect(holdings[0]?.priceUsd).toMatchObject({ kind: "missing", reason: "no_price" });
    },
  );

  it.each([0, "0", 255, "255"])("accepts decimals %j in the 0 to 255 range", async (decimals) => {
    const ok = { ...rows[1], decimals, balance_raw: "1000000", balance: null };
    const c = client(vi.fn(async () => page([ok])) as unknown as typeof fetch);
    const { holdings } = await getWalletBalances(c, OWNER);
    expect(holdings[0]?.amountUnavailable).toBeUndefined();
    expect(holdings[0]?.decimals).toBe(Number(decimals));
  });

  it("keeps raw amounts exact beyond float precision and drops zero balances", async () => {
    const big = { ...rows[1], balance_raw: "123456789012345678901234567", balance: null };
    const zero = { ...rows[2], balance_raw: "0" };
    const c = client(vi.fn(async () => page([big, zero])) as unknown as typeof fetch);
    const { holdings } = await getWalletBalances(c, OWNER);
    expect(holdings).toHaveLength(1);
    expect(holdings[0]?.rawAmount).toBe("123456789012345678901234567");
  });

  it("reads every page and logs each call", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({
      ...rows[1],
      address: `MINT${i}`,
    }));
    const f = vi
      .fn()
      .mockImplementationOnce(async () => page(full))
      .mockImplementationOnce(async () => page([rows[0]])) as unknown as typeof fetch &
      ReturnType<typeof vi.fn>;
    const c = client(f);
    const { holdings, truncated } = await getWalletBalances(c, OWNER);
    expect(f).toHaveBeenCalledTimes(2);
    expect(String(f.mock.calls[1]?.[0])).toContain("page=2");
    expect(holdings).toHaveLength(101);
    expect(truncated).toBe(false);
    expect(c.log.entries.map((e) => e.params.page)).toEqual(["1", "2"]);
  });

  it("stops at the page cap and says it truncated", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({
      ...rows[1],
      address: `MINT${i}`,
    }));
    const f = vi.fn(async () => page(full)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const { truncated } = await getWalletBalances(client(f), OWNER);
    expect(f).toHaveBeenCalledTimes(WALLET_BALANCES_MAX_PAGES);
    expect(truncated).toBe(true);
  });

  it("rejects an invalid address before any fetch", async () => {
    const f = vi.fn() as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    await expect(getWalletBalances(client(f), "not-an-address")).rejects.toBeInstanceOf(
      InvalidAddressError,
    );
    await expect(getWalletBalances(client(f), "../x?y=1")).rejects.toBeInstanceOf(
      InvalidAddressError,
    );
    expect(f).not.toHaveBeenCalled();
  });

  it("sends the key only in the header", async () => {
    const f = vi.fn(async () => page(rows)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const c = client(f);
    await getWalletBalances(c, OWNER);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain(KEY);
    expect((init.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe(KEY);
    expect(JSON.stringify(c.log)).not.toContain(KEY);
  });
});
