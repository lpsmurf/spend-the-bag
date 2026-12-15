import { describe, expect, it } from "vitest";
import { classify, estimateExitUsd } from "../src";

describe("valuation", () => {
  it("deep pools exit near spot", () => {
    expect(estimateExitUsd(40, 2_000_000, 0)).toBeGreaterThan(39.99);
  });

  it("thin pools lose value to price impact", () => {
    const exit = estimateExitUsd(40, 3_000, 30);
    expect(exit).toBeLessThan(40 * 0.98);
    expect(classify(40, exit).class).toBe("thin");
  });

  it("classes dust, spendable and not tradeable", () => {
    expect(classify(0.2, 0.2).class).toBe("dust");
    expect(classify(40, Number.NaN).class).toBe("not_tradeable");
    expect(classify(Number.NaN, 40).class).toBe("not_tradeable");
    expect(classify(40, 39.9).class).toBe("spendable");
    expect(classify(undefined, undefined).class).toBe("not_tradeable");
  });
});
