import { describe, expect, it, vi } from "vitest";
import { getHoldingsCached } from "../lib/server/holdings";
import { allow, BudgetExceededError, CallBudget } from "../lib/server/rate-limit";

describe("allow", () => {
  it("blocks past the limit and recovers after the window", () => {
    expect([1, 2, 3].map(() => allow("k1", 2, 1000, 0))).toEqual([true, true, false]);
    expect(allow("k1", 2, 1000, 1001)).toBe(true);
  });
});

describe("CallBudget", () => {
  it("runs out and refills as the window moves", () => {
    const b = new CallBudget(2, 1000);
    b.reserve(0);
    b.reserve(10);
    expect(() => b.reserve(11)).toThrow(BudgetExceededError);
    expect(b.hasRoom(20)).toBe(false);
    expect(b.hasRoom(1001)).toBe(true);
  });
});

describe("getHoldingsCached", () => {
  it("refuses with BudgetExceededError when the budget is spent", async () => {
    const b = new CallBudget(1);
    b.reserve();
    vi.stubEnv("COINGECKO_API_KEY", "k");
    await expect(
      getHoldingsCached("11111111111111111111111111111112", "USD", { COINGECKO_API_KEY: "k" }, b),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    vi.unstubAllEnvs();
  });
});
