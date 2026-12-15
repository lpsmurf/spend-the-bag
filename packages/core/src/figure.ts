/**
 * Grounded figures (constitution I). Every number shown to a user is a Figure that carries the
 * calls that produced it. A missing value is its own type, never a zero.
 */

export type Source = "coingecko" | "jupiter" | "solana-rpc" | "superteam" | "cryptorefills";

/** Points at one entry in a CallLog. */
export interface CallRef {
  callId: string;
  source: Source;
  /** Path template, for example `/onchain/simple/networks/solana/token_price/{addresses}`. */
  endpoint: string;
  /** ISO 8601 UTC time the response was received. */
  asOf: string;
}

export interface Figure<T = number> {
  kind: "figure";
  value: T;
  /** `USD`, `EUR`, `token`, `percent`, `count`, ... */
  unit: string;
  sources: CallRef[];
  /** Oldest `asOf` among the sources. */
  asOf: string;
  stale: boolean;
}

export type MissingReason =
  "no_price" | "no_market" | "upstream_error" | "not_supported" | "stale" | "not_implemented";

export interface Missing {
  kind: "missing";
  reason: MissingReason;
  detail?: string;
  sources: CallRef[];
}

export type Maybe<T = number> = Figure<T> | Missing;

export function figure<T>(value: T, unit: string, sources: CallRef[]): Figure<T> {
  if (sources.length === 0) {
    throw new Error("A figure needs at least one source (constitution I).");
  }
  return { kind: "figure", value, unit, sources, asOf: oldest(sources), stale: false };
}

export function missing(reason: MissingReason, sources: CallRef[] = [], detail?: string): Missing {
  return detail === undefined
    ? { kind: "missing", reason, sources }
    : { kind: "missing", reason, sources, detail };
}

export function isFigure<T>(x: Maybe<T>): x is Figure<T> {
  return x.kind === "figure";
}

/** A figure computed from other figures: sources are merged (deduplicated), staleness propagates. */
export function derive<T>(inputs: Figure<unknown>[], value: T, unit: string): Figure<T> {
  const seen = new Map<string, CallRef>();
  for (const input of inputs) {
    for (const ref of input.sources) seen.set(ref.callId, ref);
  }
  const out = figure(value, unit, [...seen.values()]);
  out.stale = inputs.some((i) => i.stale);
  return out;
}

/** Marks a figure stale when its oldest source is older than `maxAgeMs`. */
export function withFreshness<T>(f: Figure<T>, now: Date, maxAgeMs: number): Figure<T> {
  const age = now.getTime() - Date.parse(f.asOf);
  return { ...f, stale: f.stale || age > maxAgeMs };
}

function oldest(refs: CallRef[]): string {
  let min = refs[0]?.asOf ?? "";
  for (const r of refs) if (r.asOf < min) min = r.asOf;
  return min;
}
