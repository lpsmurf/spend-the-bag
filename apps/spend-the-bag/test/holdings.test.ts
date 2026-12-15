import { isFigure } from "@long-tail/core";
import { describe, expect, it, vi } from "vitest";
import { currencyForLocale } from "../lib/currency";
import { buildHoldings } from "../lib/server/holdings";

const A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const B = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const OWNER = "11111111111111111111111111111111";

// Synthetic response shapes, routed by URL or RPC method.
function fakeFetch(extraRows: Record<string, unknown>[] = []) {
  return vi.fn(async (url: string | URL) => {
    const u = String(url);
    const json = (v: unknown) => new Response(JSON.stringify(v));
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
                balance: null,
                price_usd: "3",
                total_reserve_in_usd: "5000000",
              },
              {
                token_type: "spl",
                address: B,
                decimals: "0",
                balance_raw: "3",
                price_usd: "0.01",
                total_reserve_in_usd: null,
              },
              ...extraRows,
            ],
          },
        },
      });
    }
    if (u.includes("token_price")) {
      return json({ data: { attributes: { token_prices: { [A]: "3", [B]: "0.01" } } } });
    }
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
  }) as unknown as typeof fetch;
}

describe("buildHoldings", () => {
  it("values a wallet in local money with totals and a call log", async () => {
    const res = await buildHoldings(OWNER, "eur", { COINGECKO_API_KEY: "k" }, fakeFetch());
    expect(res.currency).toBe("EUR");
    const [alpha, beta] = res.rows;
    expect(alpha).toMatchObject({ name: "Alpha", class: "spendable", amount: 10 });
    expect(alpha && isFigure(alpha.value) && alpha.value.value).toBeCloseTo(27); // 10 × $3 × 0.9
    expect(beta?.class).toBe("dust");
    expect(isFigure(res.totals.spendable) && res.totals.spendable.value).toBeLessThanOrEqual(27);
    expect(isFigure(res.totals.all) && res.totals.all.value).toBeCloseTo(27.027);
    const endpoints = res.callLog.map((e) => e.endpoint);
    expect(endpoints).toContain("/onchain/wallets/{address}/balances");
    expect(endpoints).toContain("/exchange_rates");
  });
});

describe("buildHoldings edge cases", () => {
  it("shows an amount and value as unavailable when decimals are null", async () => {
    const odd = {
      token_type: "spl",
      address: "C".repeat(44),
      decimals: null,
      balance_raw: "1000000",
    };
    const res = await buildHoldings(OWNER, "usd", { COINGECKO_API_KEY: "k" }, fakeFetch([odd]));
    const row = res.rows.find((r) => r.mint === odd.address);
    expect(row?.amount).toMatchObject({ kind: "missing" });
    expect(row?.value).toMatchObject({ kind: "missing" });
    expect(res.truncated).toBeUndefined();
  });

  it("reports truncation when the wallet has more tokens than were read", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({
      token_type: "spl",
      address: `T${String(i).padStart(3, "0")}`.padEnd(44, "X"),
      decimals: "0",
      balance_raw: "1",
      price_usd: "1",
    }));
    const f = vi.fn(async (url: string | URL) => {
      const u = String(url);
      const json = (v: unknown) => new Response(JSON.stringify(v));
      if (u.includes("/onchain/wallets/"))
        return json({ data: { attributes: { balances: full } } });
      if (u.includes("exchange_rates"))
        return json({ rates: { usd: { name: "US Dollar", unit: "$", value: 1, type: "fiat" } } });
      return json({ data: [], included: [] });
    }) as unknown as typeof fetch;
    const res = await buildHoldings(OWNER, "usd", { COINGECKO_API_KEY: "k" }, f);
    expect(res.truncated).toEqual({ shown: 100 });
  });
});

describe("currencyForLocale", () => {
  it.each([
    ["es-ES", "EUR"],
    ["en-NG", "NGN"],
    ["fil-PH", "PHP"],
    ["en", "USD"],
    [undefined, "USD"],
  ])("%s → %s", (locale, cur) => expect(currencyForLocale(locale)).toBe(cur));
});
