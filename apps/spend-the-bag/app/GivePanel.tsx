"use client";

import { formatMoney, isFigure, type Maybe } from "@long-tail/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { CHARITIES, MAX_GIVE_USDC, MIN_GIVE_USDC } from "../lib/charities";
import type { Prefill } from "../lib/deeplink";
import { feeLine } from "../lib/fees";
import { hasPendingRecord } from "../lib/payflow";
import { createRequestGuard, isExpired } from "../lib/plan";
import type { GivePlanResponse } from "../lib/server/plan";
import { PayFlow } from "./PayFlow";
import { SourceLink } from "./SourceLink";

const AMOUNTS = [5, 10, 25];

/**
 * Give: sell leftover tokens to USDC and send it to a charity from the fixed registry
 * (lib/charities.ts). The recipient is picked from that list only; nothing typed or passed in a
 * URL can become one. Any service fee is added on top, so the charity gets the full amount.
 */
export function GivePanel({
  who,
  currency,
  prefill = null,
  sweepable = 0,
}: {
  who: Record<string, string>;
  currency: string;
  prefill?: Extract<Prefill, { intent: "give" }> | null;
  /** Tokens besides SOL and stablecoins that a dust sweep may sell (a hint; the server decides). */
  sweepable?: number;
}) {
  const [charityId, setCharityId] = useState(prefill?.charityId ?? CHARITIES[0]?.id ?? "");
  const [amount, setAmount] = useState(prefill?.amountUsdc ?? (AMOUNTS[0] as number));
  const [plan, setPlan] = useState<GivePlanResponse | null>(null);
  // Dust sweep: the server picks the small tokens and sizes the gift from what they sell for.
  const [sweep, setSweep] = useState(false);
  const sweepRef = useRef(false);
  sweepRef.current = sweep;
  const [payPlan, setPayPlan] = useState<GivePlanResponse | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const planRef = useRef<GivePlanResponse | null>(null);
  planRef.current = plan;
  const onPayLock = useCallback((locked: boolean) => {
    setPayPlan((held) => (locked ? (held ?? planRef.current) : null));
  }, []);
  // An unfinished purchase from this wallet is recovered in "Spend it"; nothing new starts here.
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (who.owner) setPending(hasPendingRecord(window.localStorage, who.owner));
  }, [who.owner]);
  const locked = payPlan !== null || pending;
  const guard = useRef(createRequestGuard());
  useEffect(() => {
    const g = guard.current;
    return () => g.cancel();
  }, []);
  useEffect(() => {
    if (!plan) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [plan]);
  const stale = plan ? isExpired(plan.expiresAt, now) : false;
  const charity = CHARITIES.find((c) => c.id === charityId);
  const amountOk = Number.isFinite(amount) && amount >= MIN_GIVE_USDC && amount <= MAX_GIVE_USDC;

  const clearPlan = () => {
    setSweep(false);
    guard.current.cancel();
    setBusy(false);
    setPlan(null);
    setError("");
  };

  async function makePlan(asSweep = sweepRef.current) {
    if (!charity || (!asSweep && !amountOk)) return;
    setBusy(true);
    setError("");
    setPlan(null);
    const { id, signal } = guard.current.begin();
    const qs = new URLSearchParams({
      ...who,
      currency,
      charity: charity.id,
      ...(asSweep ? { sweep: "1" } : { amount: amount.toFixed(2) }),
    });
    try {
      const res = await fetch(`/api/give/plan?${qs}`, { signal });
      const body = (await res.json()) as GivePlanResponse | { error: string };
      if (!guard.current.isCurrent(id)) return;
      if ("error" in body) setError(body.error);
      else {
        if (asSweep) setAmount(body.amountUsdc);
        setPlan(body);
      }
    } catch {
      if (guard.current.isCurrent(id)) setError("Could not reach the server.");
    } finally {
      if (guard.current.isCurrent(id)) setBusy(false);
    }
  }

  const usdc = (m: Maybe<number>) => (isFigure(m) ? `${m.value.toFixed(2)} USDC` : "n/a");
  const money = (m: Maybe<number>) => (isFigure(m) ? formatMoney(m.value, currency) : "n/a");

  return (
    <section className="buy give">
      <h2>Give it</h2>
      {sweepable > 0 && !prefill && (
        <div className="sweep">
          <p>
            <strong>Got dust? Give all of it in one click.</strong> We find the small tokens in this
            wallet (up to {sweepable === 1 ? "1 token" : `${sweepable} tokens`} besides SOL and
            stablecoins), sell them for USDC and send it to {charity ? charity.name : "the charity"}
            . You approve it in your wallet, and every donation counts toward your DUST points.
          </p>
          <button
            type="button"
            className="primary"
            disabled={busy || locked || !charity}
            onClick={() => {
              setSweep(true);
              void makePlan(true);
            }}
          >
            {busy && sweep ? "Finding your dust..." : "Give all my dust"}
          </button>
        </div>
      )}
      <p className="muted">
        Send what your leftover tokens are worth to a charity. You choose the amount; it arrives on
        Solana — in USDC (a dollar-pegged token, so 10 USDC is about $10) or in SOL for charities
        that only take SOL.
      </p>
      <div className="picker">
        <label className="field">
          Charity
          <select
            value={charityId}
            disabled={locked}
            onChange={(e) => {
              setCharityId(e.target.value);
              clearPlan();
            }}
          >
            {CHARITIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.campaign}
              </option>
            ))}
          </select>
        </label>
        {charity && (
          <p className="muted recipient">
            Receives the money: {charity.name}, campaign &ldquo;{charity.campaign}&rdquo;, wallet{" "}
            <code>{charity.wallet}</code>.{" "}
            <a href={charity.url} target="_blank" rel="noreferrer">
              The charity&apos;s own page
            </a>
            {charity.sourceUrls
              .filter((u) => u !== charity.url)
              .map((u) => (
                <span key={u}>
                  {" · "}
                  <a href={u} target="_blank" rel="noreferrer">
                    where they publish this wallet
                  </a>
                </span>
              ))}
          </p>
        )}
        <div className="amounts">
          {AMOUNTS.map((a) => (
            <button
              key={a}
              type="button"
              className={a === amount ? "chip on" : "chip"}
              disabled={locked}
              onClick={() => {
                setAmount(a);
                clearPlan();
              }}
            >
              {a} USDC
            </button>
          ))}
          <label className="field inline">
            Other amount (USDC)
            <input
              type="number"
              min={MIN_GIVE_USDC}
              max={MAX_GIVE_USDC}
              step="0.01"
              value={amount}
              disabled={locked}
              onChange={(e) => {
                setAmount(Number(e.target.value));
                clearPlan();
              }}
            />
          </label>
        </div>
        <button
          type="button"
          className="primary"
          disabled={busy || locked || !amountOk || !charity}
          onClick={() => {
            setSweep(false);
            void makePlan(false);
          }}
        >
          {busy && !sweep ? "Getting quotes..." : "Preview this donation"}
        </button>
      </div>
      {pending && (
        <p className="error" role="alert">
          A purchase from this wallet is not finished yet — you likely closed the tab mid-payment.{" "}
          <a href="#spend-it">Settle it under &ldquo;Spend it&rdquo;</a> first.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {plan && (
        <div className="plan">
          {sweep && (
            <p className="ok">
              Dust sweep: sells{" "}
              {plan.legs.length === 1 ? "1 small token" : `${plan.legs.length} small tokens`} and
              gives what they fetch. Your USDC stays where it is.
            </p>
          )}
          <ul className="legs">
            <li>
              To {plan.charity.name}:{" "}
              <strong>
                {plan.asset === "SOL"
                  ? `≈${(Number(plan.solLamports ?? 0) / 1e9).toFixed(4)} SOL (${plan.amountUsdc.toFixed(2)} USDC)`
                  : `${plan.amountUsdc.toFixed(2)} USDC`}
              </strong>
            </li>
            <li className="fee-line">
              {feeLine(plan.fee)}
              {plan.fee.usdc > 0 && " Added on top; the charity gets the full amount."}
            </li>
            <li>Total from your wallet: {(plan.amountUsdc + plan.fee.usdc).toFixed(2)} USDC</li>
          </ul>
          {!sweep && isFigure(plan.usdcHeld) && plan.usdcHeld.value > 0 && (
            <p>
              You already hold {usdc(plan.usdcHeld)}, used first.
              <SourceLink figure={plan.usdcHeld} log={plan.callLog} />
            </p>
          )}
          {plan.legs.length > 0 && (
            <ul className="legs">
              {plan.legs.map((l) =>
                l.outputMint && l.mode === "ExactOut" ? (
                  <li key={l.mint + l.rawAmount}>
                    Swap {l.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })}{" "}
                    {l.symbol ?? "USDC"} for ≈{(Number(l.outAmount ?? 0) / 1e9).toFixed(4)} SOL
                  </li>
                ) : l.outputMint ? (
                  <li key={l.mint + l.rawAmount}>
                    Swap {l.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })}{" "}
                    {l.symbol ?? l.name ?? "tokens"} into SOL, at least {usdc(l.minUsdc)} in value
                    <SourceLink figure={l.minUsdc} log={plan.callLog} />
                  </li>
                ) : (
                  <li key={l.mint}>
                    Sell {l.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })}{" "}
                    {l.symbol ?? l.name ?? "tokens"} for at least {usdc(l.minUsdc)}
                    <SourceLink figure={l.minUsdc} log={plan.callLog} />
                  </li>
                ),
              )}
            </ul>
          )}
          {stale && !locked && (
            <p className="error" role="alert">
              These quotes have expired. Refresh the quote before relying on them.
            </p>
          )}
          {plan.quotesUnavailable ? (
            <p className="error" role="alert">
              Quotes are unavailable right now. Try again in a minute.
            </p>
          ) : plan.balanceStale ? (
            <p className="error" role="alert">
              Your wallet balance is out of date, so coverage is not confirmed. Refresh the quote to
              check it again.
            </p>
          ) : plan.covered && !stale ? (
            <p className="ok" role="status">
              That covers it, with {usdc(plan.coveredUsdc)} guaranteed after price movement.
            </p>
          ) : plan.covered || stale ? null : (
            <p className="error" role="alert">
              You are about {money(plan.shortfallLocal)} short. Try a smaller amount.
            </p>
          )}
          {(stale || plan.balanceStale) && !locked && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void makePlan()}
            >
              {busy ? "Getting quotes..." : "Refresh quote"}
            </button>
          )}
          {who.owner && (payPlan || (plan.covered && !plan.quotesUnavailable)) && (
            <PayFlow
              plan={payPlan ?? plan}
              owner={who.owner}
              country="US"
              expired={stale}
              onLockChange={onPayLock}
              onRecover={() => setPending(true)}
              onReplan={() => {
                setPayPlan(null);
                void makePlan();
              }}
              onDone={() => {
                setPayPlan(null);
                clearPlan();
              }}
            />
          )}
          {plan.covered && !who.owner && (
            <p className="muted">Connect your wallet to give. The sample wallet is view-only.</p>
          )}
        </div>
      )}
    </section>
  );
}
