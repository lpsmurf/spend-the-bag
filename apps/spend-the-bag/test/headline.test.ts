import { type CallRef, figure, missing } from "@long-tail/core";
import { describe, expect, it } from "vitest";
import {
  FRESHNESS_MS,
  hasLookupOutage,
  isStale,
  oldestAsOf,
  rowLabel,
  selectHeadline,
} from "../lib/headline";
import type { HoldingRow, HoldingsResponse } from "../lib/types";

const ref = (asOf: string, callId = "c1"): CallRef => ({
  callId,
  source: "coingecko",
  endpoint: "/x",
  asOf,
});
const T0 = "2026-12-01T10:00:00.000Z";

function row(value: HoldingRow["value"], cls: HoldingRow["class"] = "dust"): HoldingRow {
  return { mint: "m", amount: 1, class: cls, reason: "", value, spendable: missing("no_market") };
}
function res(
  rows: HoldingRow[],
  spendable = missing("no_market") as HoldingsResponse["totals"]["spendable"],
) {
  return {
    owner: "o",
    currency: "USD",
    asOf: T0,
    rows,
    totals: { all: missing("no_market"), spendable },
    callLog: [],
  } satisfies HoldingsResponse;
}

describe("selectHeadline", () => {
  it("is empty with no rows", () => expect(selectHeadline(res([])).kind).toBe("empty"));
  it("is spend when something is spendable", () => {
    const s = figure(5, "USD", [ref(T0)]);
    expect(selectHeadline(res([row(s, "spendable")], s)).kind).toBe("spend");
  });
  it("is dust when prices came back and nothing is big enough", () => {
    expect(selectHeadline(res([row(figure(0.01, "USD", [ref(T0)]))])).kind).toBe("dust");
  });
  it("says unavailable when prices came back but the market lookup failed", () => {
    const r = row(figure(500, "USD", [ref(T0)]));
    r.spendable = missing("upstream_error", [], "market down");
    const h = selectHeadline(res([r]));
    expect(h.kind).toBe("unavailable");
  });
  it("says prices are unavailable when the price call failed", () => {
    const h = selectHeadline(res([row(missing("upstream_error"))]));
    expect(h.kind).toBe("unavailable");
  });
  it("says prices are unavailable when no token has a price", () => {
    expect(selectHeadline(res([row(missing("no_price")), row(missing("no_price"))])).kind).toBe(
      "unavailable",
    );
  });
  it("keeps dust when only some tokens lack a price", () => {
    const rows = [row(figure(0.01, "USD", [ref(T0)])), row(missing("no_price"))];
    expect(selectHeadline(res(rows)).kind).toBe("dust");
  });
});

describe("thin holdings and outages", () => {
  const LABELS = {
    spendable: "Can spend",
    thin: "Hard to sell",
    dust: "Too small to spend",
    not_tradeable: "No market found",
  } as const;
  it("is thin, not dust, for a priced token with no confirmed market", () => {
    const r = row(figure(100, "USD", [ref(T0)]), "thin");
    r.spendable = missing("no_market");
    expect(selectHeadline(res([r])).kind).toBe("thin");
  });
  it("is thin when a token has no market", () => {
    const rows = [row(figure(0.01, "USD", [ref(T0)])), row(missing("no_price"), "not_tradeable")];
    expect(selectHeadline(res(rows)).kind).toBe("thin");
  });
  it("labels a failed lookup as unavailable, a real miss as no market", () => {
    const failed = row(figure(5, "USD", [ref(T0)]), "not_tradeable");
    failed.spendable = missing("upstream_error");
    expect(rowLabel(failed, LABELS)).toBe("Market data unavailable");
    const miss = row(missing("no_price"), "not_tradeable");
    expect(rowLabel(miss, LABELS)).toBe("No market found");
    expect(rowLabel(row(missing("upstream_error"), "not_tradeable"), LABELS)).toBe(
      "Market data unavailable",
    );
  });
  it("flags an outage even when the headline has numbers", () => {
    const s = figure(5, "USD", [ref(T0)]);
    const bad = row(missing("upstream_error"), "not_tradeable");
    const data = res([row(s, "spendable"), bad], s);
    expect(selectHeadline(data).kind).toBe("spend");
    expect(hasLookupOutage(data)).toBe(true);
    expect(hasLookupOutage(res([row(s, "spendable")], s))).toBe(false);
  });
});

describe("staleness", () => {
  const t = Date.parse(T0);
  it("is fresh inside the limit and stale past it", () => {
    expect(isStale(T0, new Date(t + FRESHNESS_MS))).toBe(false);
    expect(isStale(T0, new Date(t + FRESHNESS_MS + 1))).toBe(true);
  });
  it("finds the oldest source asOf", () => {
    const old = "2026-12-01T09:00:00.000Z";
    const r = res([row(figure(1, "USD", [ref(old, "c2"), ref(T0)]))]);
    expect(oldestAsOf(r)).toBe(old);
    expect(oldestAsOf(res([]))).toBe(T0);
  });
});
