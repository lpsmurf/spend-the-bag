import {
  type Figure,
  type HoldingClass,
  isFigure,
  type Maybe,
  withFreshness,
} from "@long-tail/core";
import type { HoldingRow, HoldingsResponse } from "./types";

/** Prices older than this are labelled stale and the user is offered a refresh (constitution I). */
export const FRESHNESS_MS = 2 * 60_000;

export type Headline =
  | { kind: "empty" }
  | { kind: "spend" }
  | { kind: "thin" }
  | { kind: "dust" }
  | { kind: "unavailable"; message: string };

/** Oldest `asOf` among every source behind the figures on screen; the response time if none. */
export function oldestAsOf(data: HoldingsResponse): string {
  let min = data.asOf;
  const all: Maybe<number>[] = [data.totals.all, data.totals.spendable];
  for (const r of data.rows) all.push(r.value, r.spendable);
  for (const m of all) for (const s of m.sources) if (s.asOf < min) min = s.asOf;
  return min;
}

/** Same staleness rule as the core: stale once the oldest source is past `maxAgeMs`. */
export function isStale(asOf: string, now: Date, maxAgeMs = FRESHNESS_MS): boolean {
  const probe: Figure<number> = {
    kind: "figure",
    value: 0,
    unit: "",
    sources: [],
    asOf,
    stale: false,
  };
  return withFreshness(probe, now, maxAgeMs).stale;
}

/**
 * Picks the headline. A price lookup that failed must not read as "dust": only say nothing is
 * worth spending when the prices actually came back.
 */
export function selectHeadline(data: HoldingsResponse): Headline {
  if (data.rows.length === 0) return { kind: "empty" };
  if (isFigure(data.totals.spendable) && data.totals.spendable.value > 0) return { kind: "spend" };
  const failed = data.rows.some((r) => !isFigure(r.value) && r.value.reason === "upstream_error");
  if (failed) {
    return {
      kind: "unavailable",
      message:
        "We could not get prices right now, so we cannot tell what you can spend. Try again in a moment.",
    };
  }
  if (data.rows.some((r) => !isFigure(r.spendable) && r.spendable.reason === "upstream_error")) {
    return {
      kind: "unavailable",
      message:
        "We could not check how easily your tokens can be sold right now, so we cannot tell what you can spend. Try again in a moment.",
    };
  }
  if (data.rows.every((r) => !isFigure(r.value))) {
    return {
      kind: "unavailable",
      message:
        "We could not find prices for the tokens in this wallet, so we cannot tell what you can spend.",
    };
  }
  // Holdings with no market, or too thin to sell, are not "dust": we do not know they are small.
  if (data.rows.some((r) => r.class === "thin" || r.class === "not_tradeable")) {
    return { kind: "thin" };
  }
  return { kind: "dust" };
}

const isUpstreamError = (m: Maybe<number>) => !isFigure(m) && m.reason === "upstream_error";

/** True when a price or market lookup failed for this row, as opposed to the token having none. */
export function rowLookupFailed(row: HoldingRow): boolean {
  return isUpstreamError(row.value) || isUpstreamError(row.spendable);
}

/** True when any row's lookup failed; shown even next to a headline that has numbers. */
export function hasLookupOutage(data: HoldingsResponse): boolean {
  return data.rows.some(rowLookupFailed);
}

/** Badge text for a row: an outage reads as unavailable, not as "no market found". */
export function rowLabel(row: HoldingRow, labels: Record<HoldingClass, string>): string {
  return row.class === "not_tradeable" && rowLookupFailed(row)
    ? "Market data unavailable"
    : labels[row.class];
}
