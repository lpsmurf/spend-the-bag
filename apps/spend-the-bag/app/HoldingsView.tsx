"use client";

import {
  CoinGeckoAttribution,
  formatMoney,
  type HoldingClass,
  isFigure,
  type Maybe,
} from "@long-tail/core";
import { useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { charityById } from "../lib/charities";
import { CURRENCIES, currencyForLocale } from "../lib/currency";
import type { Prefill } from "../lib/deeplink";
import { hasLookupOutage, isStale, oldestAsOf, rowLabel, selectHeadline } from "../lib/headline";
import { MAX_SWEEP_TOKENS, sweepHint } from "../lib/sweep";
import type { ApiError, HoldingRow, HoldingsResponse } from "../lib/types";
import { BuyPanel } from "./BuyPanel";
import { GivePanel } from "./GivePanel";
import { WalletButton } from "./landing/WalletButton";
import { SourceLink } from "./SourceLink";

const LABEL: Record<HoldingClass, string> = {
  spendable: "Can spend",
  thin: "Hard to sell",
  dust: "Too small to sell alone",
  not_tradeable: "No market found",
};

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: HoldingsResponse };

export function HoldingsView({
  sampleAvailable,
  prefill = null,
}: {
  sampleAvailable: boolean;
  prefill?: Prefill | null;
}) {
  const { publicKey } = useWallet();
  const [currency, setCurrency] = useState(prefill?.currency ?? "USD");
  const [sample, setSample] = useState(false);
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    // A link that names a currency wins over the browser's locale.
    if (!prefill?.currency) setCurrency(currencyForLocale(navigator.language));
  }, [prefill?.currency]);

  const owner = publicKey?.toBase58();
  const inFlight = useRef<AbortController | null>(null);
  const load = useCallback(
    async (refresh = false) => {
      // Only the newest request may touch state: abort the previous one, then check identity.
      inFlight.current?.abort();
      if (!owner && !sample) {
        inFlight.current = null;
        return setState({ kind: "idle" });
      }
      const ctrl = new AbortController();
      inFlight.current = ctrl;
      const current = () => inFlight.current === ctrl && !ctrl.signal.aborted;
      setState({ kind: "loading" });
      const qs = new URLSearchParams({
        currency,
        ...(refresh ? { refresh: "1" } : {}),
        ...(sample && !owner ? { sample: "1" } : { owner: owner ?? "" }),
      });
      try {
        const res = await fetch(`/api/holdings?${qs}`, { signal: ctrl.signal });
        const body = (await res.json()) as HoldingsResponse | ApiError;
        if (!current()) return;
        if (!res.ok || "error" in body) {
          setState({
            kind: "error",
            message: "error" in body ? body.error : "Something went wrong.",
          });
        } else setState({ kind: "ready", data: body });
      } catch {
        if (current()) setState({ kind: "error", message: "Could not reach the server." });
      }
    },
    [owner, sample, currency],
  );

  useEffect(() => {
    void load();
    return () => inFlight.current?.abort();
  }, [load]);

  return (
    <section className="holdings" data-state={state.kind}>
      <div className="toolbar">
        <WalletButton />
        <label>
          Show in{" "}
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>

      {state.kind === "idle" && (
        <div className="empty">
          {prefill && (
            <p className="prefill-note" role="status">
              {prefill.intent === "give"
                ? `Your link sets up a ${prefill.amountUsdc} USDC gift${
                    charityById(prefill.charityId)
                      ? ` to ${charityById(prefill.charityId)?.campaign}`
                      : ""
                  }. Connect your wallet to continue.`
                : "Your link sets up a purchase. Connect your wallet to continue."}
            </p>
          )}
          <p>Connect your wallet to see what your tokens are really worth.</p>
          {sampleAvailable && (
            <button type="button" className="link" onClick={() => setSample(true)}>
              Try with a sample wallet
            </button>
          )}
        </div>
      )}
      {state.kind === "loading" && (
        <p className="muted" aria-live="polite">
          Checking prices and markets...
        </p>
      )}
      {state.kind === "error" && (
        <div className="error-box" role="alert">
          <p>{state.message}</p>
          <button type="button" className="link" onClick={() => void load(true)}>
            Try again
          </button>
        </div>
      )}
      {state.kind === "ready" && (
        <Result data={state.data} isSample={sample && !owner} onRefresh={() => void load(true)} />
      )}
      {state.kind === "ready" && state.data.rows.length > 0 && (
        <BuyPanel
          who={owner ? { owner } : { sample: "1" }}
          currency={state.data.currency}
          prefill={prefill?.intent === "buy" ? prefill : null}
        />
      )}
      {state.kind === "ready" && state.data.rows.length > 0 && (
        <GivePanel
          who={owner ? { owner } : { sample: "1" }}
          currency={state.data.currency}
          prefill={prefill?.intent === "give" ? prefill : null}
          sweepable={Math.min(MAX_SWEEP_TOKENS, sweepHint(state.data.rows))}
        />
      )}
      {owner && (
        <p className="muted">
          <a href="/points">Your DUST points</a>
        </p>
      )}

      <CoinGeckoAttribution variant="both" className="attribution" />
    </section>
  );
}

function Result({
  data,
  isSample,
  onRefresh,
}: {
  data: HoldingsResponse;
  isSample: boolean;
  onRefresh: () => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const money = (m: Maybe<number>) =>
    isFigure(m) ? formatMoney(m.value, data.currency) : "no price";
  const headline = selectHeadline(data);
  if (headline.kind === "empty") return <p className="empty">This wallet has no tokens yet.</p>;
  const { all, spendable } = data.totals;
  const asOf = oldestAsOf(data);
  const stale = isStale(asOf, now);
  return (
    <>
      {isSample && <p className="muted">Sample wallet, read-only.</p>}
      {data.truncated && (
        <p className="error">
          Totals are incomplete: showing the first {data.truncated.shown} tokens.
        </p>
      )}
      <h2 className={`total${stale ? " stale" : ""}`}>
        {headline.kind === "spend" && (
          <>
            You can spend about {money(spendable)}
            {isFigure(all) && <> of your {money(all)}</>}
          </>
        )}
        {headline.kind === "thin" && (
          <>
            Nothing here we can confirm you can sell yet
            {isFigure(all) && <> (total {money(all)})</>}
          </>
        )}
        {headline.kind === "dust" && (
          <>Nothing big enough to spend yet{isFigure(all) && <> (total {money(all)})</>}</>
        )}
        {headline.kind === "unavailable" && <>Prices are not available right now</>}
        <SourceLink figure={spendable} log={data.callLog} />
      </h2>
      {headline.kind === "unavailable" && <p className="muted">{headline.message}</p>}
      {headline.kind !== "unavailable" && hasLookupOutage(data) && (
        <p className="error">
          Market data is unavailable for some tokens right now, so this may be incomplete.
        </p>
      )}
      <p className={stale ? "error" : "muted"}>
        {stale
          ? `These prices are out of date (read ${new Date(asOf).toLocaleTimeString()}). Refresh before you act on them. `
          : `Prices read ${new Date(asOf).toLocaleTimeString()}. `}
        <button type="button" className="link" onClick={onRefresh}>
          Refresh
        </button>
      </p>
      <ul className="rows">
        {data.rows.map((r) => (
          <Row key={r.mint} row={r} money={money} log={data.callLog} />
        ))}
      </ul>
    </>
  );
}

function Row({
  row,
  money,
  log,
}: {
  row: HoldingRow;
  money: (m: Maybe<number>) => string;
  log: HoldingsResponse["callLog"];
}) {
  const name = row.name ?? `${row.mint.slice(0, 4)}...${row.mint.slice(-4)}`;
  return (
    <li className={`row ${row.class}`}>
      {row.imageUrl ? (
        // biome-ignore lint/performance/noImgElement: token logos come from many hosts
        <img src={row.imageUrl} alt="" width={36} height={36} loading="lazy" decoding="async" />
      ) : (
        <span className="logo-placeholder" aria-hidden />
      )}
      <div className="what">
        <strong>{name}</strong>
        <span className="muted">
          {typeof row.amount === "number"
            ? row.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })
            : "amount unavailable"}{" "}
          {row.symbol ?? ""}
        </span>
      </div>
      <div className="worth">
        <span>{money(row.value)}</span>
        <SourceLink figure={row.value} log={log} />
        <span className={`badge ${row.class}`}>{rowLabel(row, LABEL)}</span>
        <span className="badge-reason muted">{row.reason}</span>
      </div>
    </li>
  );
}
