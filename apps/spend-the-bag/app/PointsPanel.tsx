"use client";

import { useState } from "react";
import type { PointsResponse } from "../lib/server/points";
import { SourceLink } from "./SourceLink";

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: PointsResponse };

/** "Your DUST points", read from chain on request. No token, no promise of value. */
export function PointsPanel({ owner }: { owner: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function load() {
    setState({ kind: "loading" });
    try {
      const res = await fetch(`/api/points?owner=${encodeURIComponent(owner)}`, {
        cache: "no-store",
      });
      const body = (await res.json()) as PointsResponse | { error: string };
      if ("error" in body) setState({ kind: "error", message: body.error });
      else setState({ kind: "ready", data: body });
    } catch {
      setState({ kind: "error", message: "Could not reach the server." });
    }
  }

  return (
    <section className="buy points">
      <p className="muted">
        Points for using Spend the Bag; no promise of value. One point per US cent of a gift card
        bought or a donation sent, counted from the USDC that moved on chain.
      </p>
      {state.kind !== "loading" && (
        <button type="button" onClick={() => void load()}>
          {state.kind === "ready" ? "Check again" : "Show my points"}
        </button>
      )}
      {state.kind === "loading" && (
        <p className="muted" role="status">
          Reading your activity on Solana...
        </p>
      )}
      {state.kind === "error" && (
        <p className="error" role="alert">
          {state.message}
        </p>
      )}
      {state.kind === "ready" && !state.data.enabled && (
        <p className="muted">Points are not switched on for this app.</p>
      )}
      {state.kind === "ready" && state.data.enabled && (
        <>
          <p>
            <strong>{state.data.points ? state.data.points.value.toLocaleString() : "n/a"}</strong>{" "}
            points
            {state.data.points && (
              <SourceLink figure={state.data.points} log={state.data.callLog} />
            )}
          </p>
          {!state.data.complete && (
            <p className="muted">Only recent activity was read; older activity may be missing.</p>
          )}
          {state.data.entries.length > 0 && (
            <ul className="legs">
              {state.data.entries.map((e) => (
                <li key={e.signature}>
                  {e.kind === "give" ? "Donation" : "Gift card"}:{" "}
                  {(Number(e.usdcBase) / 1e6).toFixed(2)} USDC, {e.points} points ·{" "}
                  <a href={`https://solscan.io/tx/${e.signature}`} target="_blank" rel="noreferrer">
                    on Solscan
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
