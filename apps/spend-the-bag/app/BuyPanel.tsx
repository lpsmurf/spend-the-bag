"use client";

import { formatMoney, isFigure, type Maybe } from "@long-tail/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { type CatalogResponse as Catalog, type Product, readCatalog } from "../lib/catalog";
import type { Prefill } from "../lib/deeplink";
import { feeLine } from "../lib/fees";
import { chooseInitial } from "../lib/linked-choice";
import { hasPendingRecord } from "../lib/payflow";
import { createRequestGuard, isExpired } from "../lib/plan";
import type { PlanResponse } from "../lib/server/plan";
import { PayFlow } from "./PayFlow";
import { SourceLink } from "./SourceLink";

/** Native SOL is planned as wrapped SOL; users know it as SOL. */
const WRAPPED_SOL = "So11111111111111111111111111111111111111112";

const KIND: Record<Product["kind"], string> = {
  gift_card: "Gift card",
  top_up: "Phone top-up",
  esim: "eSIM",
};

export function BuyPanel({
  who,
  currency,
  prefill = null,
}: {
  who: Record<string, string>;
  currency: string;
  prefill?: Extract<Prefill, { intent: "buy" }> | null;
}) {
  const [country, setCountry] = useState(prefill?.country ?? "US");
  // The link's product is picked once, when the first catalog arrives.
  const linked = useRef(prefill);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [productId, setProductId] = useState("");
  const [denomination, setDenomination] = useState<number | null>(null);
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // While a payment is under way (or its receipt is showing), PayFlow keeps the plan it started
  // with and stays mounted: plan expiry only blocks starting a new payment.
  const [payPlan, setPayPlan] = useState<PlanResponse | null>(null);
  const planRef = useRef<PlanResponse | null>(null);
  planRef.current = plan;
  const onPayLock = useCallback((locked: boolean) => {
    setPayPlan((held) => (locked ? (held ?? planRef.current) : null));
  }, []);
  // A stored swap or payment from an earlier page load blocks any new purchase until PayFlow
  // has recovered it and the user dismisses the result.
  const [recovering, setRecovering] = useState(false);
  useEffect(() => {
    const owner = who.owner;
    if (!owner) return setRecovering(false);
    setRecovering(hasPendingRecord(window.localStorage, owner));
    // A purchase another tab stores for this wallet moves this tab to recovering it, too.
    const onStorage = (e: StorageEvent) => {
      if (e.key?.endsWith(`:${owner}`) && hasPendingRecord(window.localStorage, owner))
        setRecovering(true);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [who.owner]);
  const locked = payPlan !== null || recovering;
  const guard = useRef(createRequestGuard());
  // Selection changes invalidate any plan request still in flight.
  const clearPlan = () => {
    guard.current.cancel();
    setBusy(false);
    setPlan(null);
    setError("");
  };
  useEffect(() => {
    const g = guard.current;
    return () => g.cancel();
  }, []);

  useEffect(() => {
    if (prefill) return; // a link names the country
    const region = navigator.language.split(/[-_]/)[1]?.toUpperCase();
    if (region && /^[A-Z]{2}$/.test(region)) setCountry(region);
  }, [prefill]);

  useEffect(() => {
    // A changed country makes the previous catalog and any plan built from it obsolete.
    const ctrl = new AbortController();
    const g = guard.current;
    g.cancel();
    setBusy(false);
    setPlan(null);
    setError("");
    setCatalog(null);
    void fetch(`/api/catalog?country=${country}`, { signal: ctrl.signal })
      .then(async (r) => {
        const body: unknown = await r.json().catch(() => null);
        const message =
          body &&
          typeof body === "object" &&
          typeof (body as { error?: unknown }).error === "string"
            ? (body as { error: string }).error
            : "Could not load products. Try again in a minute.";
        return { catalog: readCatalog(r.ok, body), message };
      })
      .then(({ catalog: c, message }) => {
        if (ctrl.signal.aborted) return;
        // An error answer (e.g. 502 while the provider is down) is never stored as a catalog.
        if (!c) return setError(message);
        setCatalog(c);
        const want = linked.current;
        linked.current = null;
        const pick = chooseInitial(c.products, want, country);
        setProductId(pick.productId);
        setDenomination(pick.denomination);
        if (pick.notice) setError(pick.notice);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError("Could not load products.");
      });
    return () => ctrl.abort();
  }, [country]);

  // Re-check the quote lifetime every second while a plan is open.
  useEffect(() => {
    if (!plan) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [plan]);
  const stale = plan ? isExpired(plan.expiresAt, now) : false;

  const product = catalog?.products.find((p) => p.id === productId);

  async function makePlan() {
    if (!product || denomination === null) return;
    setBusy(true);
    setError("");
    setPlan(null);
    const { id, signal } = guard.current.begin();
    const qs = new URLSearchParams({
      ...who,
      currency,
      country,
      product: product.id,
      denomination: String(denomination),
    });
    try {
      const res = await fetch(`/api/plan?${qs}`, { signal });
      const body = (await res.json()) as PlanResponse | { error: string };
      if (!guard.current.isCurrent(id)) return;
      if ("error" in body) setError(body.error);
      else setPlan(body);
    } catch {
      if (guard.current.isCurrent(id)) setError("Could not reach the server.");
    } finally {
      if (guard.current.isCurrent(id)) setBusy(false);
    }
  }

  const money = (m: Maybe<number>, cur = currency) =>
    isFigure(m) ? formatMoney(m.value, cur) : "n/a";
  const usdc = (m: Maybe<number>) => (isFigure(m) ? `${m.value.toFixed(2)} USDC` : "n/a");

  return (
    <section className="buy" id="spend-it">
      <h2>Spend it</h2>
      {catalog && catalog.products.length === 0 && (
        <p className="muted">No products for {country} yet.</p>
      )}
      {catalog && catalog.products.length > 0 && (
        <div className="picker">
          {!catalog.live && (
            <p className="muted">
              {catalog.unavailable
                ? "The card provider is not answering right now, so this is the demo catalog: brands and amounts are examples and payment is off. Giving to a charity works as usual."
                : "Illustrative demo catalog: brands, availability and amounts are examples, not real products, until the payment provider is connected."}
            </p>
          )}
          <select
            value={productId}
            disabled={locked}
            onChange={(e) => {
              const p = catalog.products.find((x) => x.id === e.target.value);
              setProductId(e.target.value);
              setDenomination(p?.options[0]?.value ?? null);
              clearPlan();
            }}
          >
            {productId === "" && (
              <option value="" disabled>
                Choose a product
              </option>
            )}
            {catalog.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.brand} · {KIND[p.kind]}
              </option>
            ))}
          </select>
          <div className="amounts">
            {product?.options.map(({ value: d, denomination: label }) => (
              <button
                key={d}
                type="button"
                className={d === denomination ? "chip on" : "chip"}
                disabled={locked}
                onClick={() => {
                  setDenomination(d);
                  clearPlan();
                }}
              >
                {/* eSIMs are data plans: the provider's own label ("1 GB 7 days") says more than a number. */}
                {product.kind === "esim" && label ? label : formatMoney(d, product.currency)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="primary"
            disabled={busy || locked || denomination === null}
            onClick={makePlan}
          >
            {busy ? "Getting quotes..." : "See what to sell"}
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {recovering && who.owner && (
        <div className="plan">
          <p className="error" role="alert">
            A purchase from this wallet is not finished yet — you likely closed the tab mid-payment.
            Use &ldquo;Check the swaps again&rdquo; or &ldquo;Check again&rdquo; below to finish or
            safely abandon it. Nothing new can be bought until then.
          </p>
          <PayFlow
            plan={null}
            owner={who.owner}
            country={country}
            expired={false}
            onDone={() => {
              // A plan made before the recovery is out of date: holdings changed.
              setPayPlan(null);
              clearPlan();
              setRecovering(false);
            }}
          />
        </div>
      )}
      {plan && !recovering && (
        <div className="plan">
          <p>
            {plan.product.brand} {formatMoney(plan.denomination, plan.product.currency)} costs about{" "}
            <strong>{usdc(plan.needUsdc)}</strong> ({money(plan.priceLocal)})
            <SourceLink figure={plan.needUsdc} log={plan.callLog} />
          </p>
          {!plan.livePrice && (
            <p className="muted">
              Estimated from exchange rates: the card provider&apos;s price comes with the payment
              quote.
            </p>
          )}
          <p className="fee-line">
            {feeLine(plan.fee)}
            {plan.fee.usdc > 0 &&
              " Added to the card price; the payment quote confirms it before you sign."}
          </p>
          {isFigure(plan.usdcHeld) && plan.usdcHeld.value >= 0.01 && (
            <p>
              You already hold {usdc(plan.usdcHeld)}, used first.
              <SourceLink figure={plan.usdcHeld} log={plan.callLog} />
            </p>
          )}
          {plan.legs.length > 0 && (
            <ul className="legs">
              {plan.legs.map((l) => (
                <li key={l.mint}>
                  Sell {l.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })}{" "}
                  {l.mint === WRAPPED_SOL ? "SOL" : (l.symbol ?? l.name ?? "tokens")} for at least{" "}
                  {usdc(l.minUsdc)}
                  <SourceLink figure={l.minUsdc} log={plan.callLog} />
                </li>
              ))}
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
              {plan.legs.length > 0
                ? `Selling everything above would still leave you about ${money(plan.shortfallLocal)} short. Try a smaller amount, or add SOL or USDC to this wallet.`
                : `Nothing in this wallet can be sold for it: you are about ${money(plan.shortfallLocal)} short. Add SOL or USDC to this wallet, or try a smaller amount.`}
            </p>
          )}
          {(stale || plan.balanceStale) && !locked && (
            <button type="button" className="primary" disabled={busy} onClick={makePlan}>
              {busy ? "Getting quotes..." : "Refresh quote"}
            </button>
          )}
          {who.owner && (payPlan || (plan.covered && !plan.quotesUnavailable && plan.payable)) && (
            <PayFlow
              plan={payPlan ?? plan}
              owner={who.owner}
              country={country}
              expired={stale}
              onLockChange={onPayLock}
              onRecover={() => setRecovering(true)}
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
          {plan.covered && !plan.payable && (
            <p className="muted">
              Payment opens once the live card catalog is switched on. This product is from the demo
              list.
            </p>
          )}
          {plan.covered && plan.payable && !who.owner && (
            <p className="muted">Connect your wallet to pay. The sample wallet is view-only.</p>
          )}
        </div>
      )}
    </section>
  );
}
