import { describe, expect, it } from "vitest";
import { CallLog } from "../src";
import { buildSwapTx, jupiterQuote, type QuoteRequest } from "../src/server";
import { MINT_A, OWNER, routeFetch } from "./helpers";

const req: QuoteRequest = {
  inputMint: MINT_A,
  outputMint: "USDC",
  amount: "1000",
  mode: "ExactIn",
  slippageBps: 100,
};
// Synthetic quote bodies.
const q1 = { inAmount: "1000", outAmount: "500", otherAmountThreshold: "495", priceImpactPct: "0" };

describe("jupiter", () => {
  it("quotes with the key in a header and logs the call without it", async () => {
    const f = routeFetch({ "/quote": q1 });
    const log = new CallLog();
    const q = await jupiterQuote(req, { fetch: f, apiKey: "jk", log });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("https://api.jup.ag/swap/v1/quote?");
    expect(url).toContain("swapMode=ExactIn");
    expect(url).not.toContain("jk");
    expect(new Headers(init.headers).get("x-api-key")).toBe("jk");
    expect(q.outAmount).toMatchObject({
      value: "500",
      sources: [{ source: "jupiter", endpoint: "/quote" }],
    });
    expect(JSON.stringify(log)).not.toContain("jk");
  });

  it("builds an unsigned swap from a fresh quote", async () => {
    const f = routeFetch({
      "/quote": q1,
      "/swap": { swapTransaction: "BASE64TX", lastValidBlockHeight: 1 },
    });
    const q = await jupiterQuote(req, { fetch: f });
    const tx = await buildSwapTx(q, OWNER, { fetch: f });
    expect(tx.base64).toBe("BASE64TX");
    expect(tx.summary).toContain("at least 495");
    const body = JSON.parse(String((f.mock.calls[1] as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ userPublicKey: OWNER, quoteResponse: q1 });
  });

  it("re-quotes an expired quote and refuses when the price moved past slippage", async () => {
    let t = Date.parse("2026-12-12T12:00:00Z");
    const now = () => new Date(t);
    let calls = 0;
    const f = routeFetch({
      "/quote": () =>
        calls++ === 0 ? q1 : { ...q1, outAmount: "480", otherAmountThreshold: "475" },
      "/swap": { swapTransaction: "X", lastValidBlockHeight: 1 },
    });
    const q = await jupiterQuote(req, { fetch: f, now });
    t += 31_000;
    await expect(buildSwapTx(q, OWNER, { fetch: f, now })).rejects.toThrow(/slippage/);
  });

  const q1000 = {
    inAmount: "1000",
    outAmount: "1000",
    otherAmountThreshold: "990",
    priceImpactPct: "0",
  };

  it("refuses a refreshed ExactIn quote whose minimum output is lower than the original", async () => {
    let t = Date.parse("2026-12-12T12:00:00Z");
    const now = () => new Date(t);
    let calls = 0;
    // Output is still above the old minimum (990) but the new minimum (985) is looser.
    const f = routeFetch({
      "/quote": () =>
        calls++ === 0 ? q1000 : { ...q1000, outAmount: "995", otherAmountThreshold: "985" },
      "/swap": { swapTransaction: "X", lastValidBlockHeight: 1 },
    });
    const q = await jupiterQuote(req, { fetch: f, now });
    t += 31_000;
    await expect(buildSwapTx(q, OWNER, { fetch: f, now })).rejects.toThrow(/slippage/);
  });

  it("refuses a refreshed ExactOut quote whose maximum input is higher than the original", async () => {
    let t = Date.parse("2026-12-12T12:00:00Z");
    const now = () => new Date(t);
    let calls = 0;
    const exactOut: QuoteRequest = { ...req, mode: "ExactOut" };
    const f = routeFetch({
      "/quote": () =>
        calls++ === 0
          ? { ...q1000, otherAmountThreshold: "1010" }
          : { ...q1000, inAmount: "1005", otherAmountThreshold: "1015" },
      "/swap": { swapTransaction: "X", lastValidBlockHeight: 1 },
    });
    const q = await jupiterQuote(exactOut, { fetch: f, now });
    t += 31_000;
    await expect(buildSwapTx(q, OWNER, { fetch: f, now })).rejects.toThrow(/slippage/);
  });

  it("describes ExactOut as exact output with a maximum input", async () => {
    const f = routeFetch({
      "/quote": { ...q1000, inAmount: "1000", outAmount: "900", otherAmountThreshold: "1010" },
      "/swap": { swapTransaction: "X", lastValidBlockHeight: 1 },
    });
    const q = await jupiterQuote({ ...req, mode: "ExactOut" }, { fetch: f });
    const tx = await buildSwapTx(q, OWNER, { fetch: f });
    expect(tx.summary).toContain("at most 1010");
    expect(tx.summary).toContain("exactly 900");
    expect(tx.summary).not.toContain("at least");
  });
});
