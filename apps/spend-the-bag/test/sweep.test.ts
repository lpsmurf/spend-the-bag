import { USDC_MINT, WRAPPED_SOL_MINT } from "@long-tail/core";
import { describe, expect, it } from "vitest";
import {
  MAX_SWEEP_TOKENS,
  pickSweep,
  SWEEP_MAX_TOKEN_USD,
  sweepAmountUsdc,
  sweepHint,
} from "../lib/sweep";

const t = (mint: string, exitUsd: number, cls = "spendable") => ({ mint, class: cls, exitUsd });

describe("pickSweep", () => {
  it("keeps SOL and stablecoins, skips unsellable and big holdings, smallest first", () => {
    const picks = pickSweep([
      t(USDC_MINT, 3),
      t(WRAPPED_SOL_MINT, 2),
      t("Big", SWEEP_MAX_TOKEN_USD + 1),
      t("Thin", 4, "thin"),
      t("Dust", 0.001, "dust"),
      t("Zero", 0),
      t("B", 7),
      t("A", 1.5),
    ]);
    expect(picks.map((p) => p.mint)).toEqual(["A", "B"]);
  });

  it("takes at most MAX_SWEEP_TOKENS", () => {
    const many = Array.from({ length: 15 }, (_, i) => t(`M${i}`, i + 1));
    expect(pickSweep(many)).toHaveLength(MAX_SWEEP_TOKENS);
  });
});

describe("sweepAmountUsdc", () => {
  it("nets out the buffer and the fee, rounds down to cents, caps at the largest gift", () => {
    expect(sweepAmountUsdc(10.3, 1, 0, 0.03, 50)).toBe(10);
    expect(sweepAmountUsdc(10.3, 1, 500, 0.03, 50)).toBe(9.52);
    expect(sweepAmountUsdc(1000, 1, 0, 0.03, 50)).toBe(50);
  });
  it("is zero without a value or a USDC price", () => {
    expect(sweepAmountUsdc(0, 1, 0, 0.03, 50)).toBe(0);
    expect(sweepAmountUsdc(5, 0, 0, 0.03, 50)).toBe(0);
  });
});

describe("sweepHint", () => {
  it("counts sellable tokens besides SOL and stablecoins", () => {
    expect(sweepHint([t(USDC_MINT, 1), t("X", 1), t("Y", 1, "thin")])).toBe(1);
  });
});
