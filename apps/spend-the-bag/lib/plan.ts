import type { HoldingClass } from "@long-tail/core";

/** Safety margin on top of the price, so a small price move after quoting still covers it. */
export const BUFFER_PCT = 0.03;
/** Jupiter quotes are good for about this long. */
export const QUOTE_TTL_MS = 30_000;

export function isExpired(expiresAt: number, now: number = Date.now()): boolean {
  return now >= expiresAt;
}

/** Epoch ms when the earliest of the quotes (fetch times) expires; null when there are none. */
export function quotesExpireAt(quotedAt: number[]): number | null {
  return quotedAt.length > 0 ? Math.min(...quotedAt) + QUOTE_TTL_MS : null;
}

/**
 * Guards async plan responses: `begin` hands out a token and aborts the previous request;
 * `isCurrent` is true only for the latest token, until `cancel` invalidates it.
 */
export function createRequestGuard() {
  let latest = 0;
  let ctrl: AbortController | null = null;
  return {
    begin(): { id: number; signal: AbortSignal } {
      ctrl?.abort();
      ctrl = new AbortController();
      return { id: ++latest, signal: ctrl.signal };
    },
    isCurrent(id: number): boolean {
      return id === latest;
    },
    cancel(): void {
      ctrl?.abort();
      ctrl = null;
      latest++;
    },
  };
}

export interface PlanInput {
  mint: string;
  rawAmount: string;
  decimals: number;
  class: HoldingClass;
  /** Estimated exit value of the whole holding, USD. */
  exitUsd: number;
}

export interface PlanLeg {
  mint: string;
  /** Base units to sell. */
  rawAmount: string;
  /** Estimated USD out for this leg, before quoting. */
  estUsd: number;
}

export interface Plan {
  legs: PlanLeg[];
  targetUsd: number;
  estUsd: number;
  /** USD still missing after all spendable tokens; 0 when covered. */
  shortfallUsd: number;
}

/**
 * Chooses which tokens to sell to cover `targetUsd × (1 + bufferPct)`: only "spendable" holdings,
 * largest exit value first, selling part of the last token when that is enough. Pure; quotes come
 * later and confirm (or correct) the estimate.
 */
export function planSale(inputs: PlanInput[], targetUsd: number, bufferPct = BUFFER_PCT): Plan {
  const goal = targetUsd * (1 + bufferPct);
  const candidates = inputs
    .filter((i) => i.class === "spendable" && i.exitUsd > 0 && BigInt(i.rawAmount) > 0n)
    .sort((a, b) => b.exitUsd - a.exitUsd);
  const legs: PlanLeg[] = [];
  let est = 0;
  for (const c of candidates) {
    if (est >= goal) break;
    const need = goal - est;
    if (c.exitUsd <= need) {
      legs.push({ mint: c.mint, rawAmount: c.rawAmount, estUsd: c.exitUsd });
      est += c.exitUsd;
    } else {
      // Sell a share of this holding: exact integer maths on base units (micro-USD), plus one unit.
      const total = BigInt(c.rawAmount);
      const needM = BigInt(Math.ceil(need * 1e6));
      const exitM = BigInt(Math.max(1, Math.floor(c.exitUsd * 1e6)));
      let raw = (total * needM) / exitM + 1n;
      if (raw > total) raw = total;
      const estUsd = Number((raw * exitM) / total) / 1e6;
      legs.push({ mint: c.mint, rawAmount: raw.toString(), estUsd });
      est += estUsd;
    }
  }
  return { legs, targetUsd, estUsd: est, shortfallUsd: Math.max(0, goal - est) };
}
