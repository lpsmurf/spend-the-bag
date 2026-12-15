import type { CallLogEntry, HoldingClass, Maybe, Missing } from "@long-tail/core";

/** One row of the holdings list, amounts already in the user's currency. */
export interface HoldingRow {
  mint: string;
  name?: string;
  symbol?: string;
  imageUrl?: string;
  /** Token amount in UI units; Missing when the token's decimals are unknown. */
  amount: number | Missing;
  class: HoldingClass;
  reason: string;
  value: Maybe<number>;
  spendable: Maybe<number>;
  /** What selling all of it returns after pool depth and fees (local money), when known. */
  exit?: Maybe<number>;
}

export interface HoldingsResponse {
  owner: string;
  currency: string;
  asOf: string;
  rows: HoldingRow[];
  totals: { all: Maybe<number>; spendable: Maybe<number> };
  callLog: CallLogEntry[];
  /** Set when the wallet has more tokens than were read: rows and totals are incomplete. */
  truncated?: { shown: number };
}

export interface ApiError {
  error: string;
}
