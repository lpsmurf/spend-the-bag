import { RpcError } from "@long-tail/core";
import { CoinGeckoError } from "@long-tail/core/server";
import { describe, expect, it } from "vitest";
import { describePlanFailure } from "../lib/server/plan-failure";

describe("describePlanFailure", () => {
  it("names the wallet read when the RPC fails", () => {
    const m = describePlanFailure(
      new RpcError("getTokenAccountsByOwner", "RPC x: rpc_error -32602"),
    );
    expect(m).toMatch(/read your wallet/);
  });
  it("says rate-limited for RPC 429/403", () => {
    const m = describePlanFailure(new RpcError("m", "RPC m: http_error 429"));
    expect(m).toMatch(/rate-limiting/);
  });
  it("names the price source for CoinGecko failures", () => {
    expect(describePlanFailure(new CoinGeckoError(500, "/x", "boom"))).toMatch(/price source/);
    expect(describePlanFailure(new CoinGeckoError(429, "/x", "boom"))).toMatch(/rate-limiting/);
  });
  it("falls back to the generic message and leaks nothing", () => {
    expect(describePlanFailure(new Error("secret https://rpc?key=abc"))).toBe(
      "Could not build a plan right now. Try again.",
    );
  });
});
