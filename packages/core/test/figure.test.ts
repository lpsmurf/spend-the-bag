import { describe, expect, it } from "vitest";
import { type CallRef, derive, figure, isFigure, missing, withFreshness } from "../src";

const a: CallRef = {
  callId: "c1",
  source: "coingecko",
  endpoint: "/x",
  asOf: "2026-12-12T10:00:00.000Z",
};
const b: CallRef = {
  callId: "c2",
  source: "coingecko",
  endpoint: "/y",
  asOf: "2026-12-12T09:00:00.000Z",
};

describe("figure", () => {
  it("refuses a figure without a source", () => {
    expect(() => figure(1, "USD", [])).toThrow(/source/);
  });

  it("derive merges sources, keeps the oldest time and propagates staleness", () => {
    const x = figure(2, "USD", [a]);
    const y = { ...figure(3, "USD", [b, a]), stale: true };
    const sum = derive([x, y], 5, "USD");
    expect(sum.sources.map((s) => s.callId).sort()).toEqual(["c1", "c2"]);
    expect(sum.asOf).toBe(b.asOf);
    expect(sum.stale).toBe(true);
  });

  it("missing is never a number", () => {
    const m = missing("no_price");
    expect(isFigure(m)).toBe(false);
    expect("value" in m).toBe(false);
  });

  it("marks old figures stale", () => {
    const f = figure(1, "USD", [a]);
    expect(withFreshness(f, new Date("2026-12-12T10:00:20Z"), 30_000).stale).toBe(false);
    expect(withFreshness(f, new Date("2026-12-12T10:01:00Z"), 30_000).stale).toBe(true);
  });
});
