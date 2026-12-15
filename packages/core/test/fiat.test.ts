import { describe, expect, it, vi } from "vitest";
import { type ExchangeRates, figure, usdTo } from "../src";
import { CoinGeckoClient, toFiat } from "../src/server";

// Synthetic rates for the arithmetic only.
const rates: ExchangeRates = {
  rates: {
    usd: { name: "US Dollar", unit: "$", value: 100, type: "fiat" },
    eur: { name: "Euro", unit: "€", value: 90, type: "fiat" },
  },
};

describe("fiat", () => {
  it("converts by ratio of BTC-based rates", () => {
    expect(usdTo(10, "EUR", rates)).toBeCloseTo(9);
    expect(() => usdTo(10, "XXX", rates)).toThrow(/Unsupported/);
  });

  it("toFiat lists both the input call and the rates call", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(rates))) as unknown as typeof fetch;
    const c = new CoinGeckoClient({ apiKey: "k", fetch: f });
    const usd = figure(10, "USD", [
      {
        callId: "p1",
        source: "coingecko",
        endpoint: "/simple/price",
        asOf: "2026-12-12T00:00:00Z",
      },
    ]);
    const eur = await toFiat(c, usd, "eur");
    expect(eur.unit).toBe("EUR");
    expect(eur.value).toBeCloseTo(9);
    expect(eur.sources.map((s) => s.endpoint)).toEqual(["/simple/price", "/exchange_rates"]);
  });
});
