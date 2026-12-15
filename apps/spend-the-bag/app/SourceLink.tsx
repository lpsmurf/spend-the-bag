"use client";

import type { CallLogEntry, Maybe } from "@long-tail/core";

/** "Where does this number come from": endpoint and time for each source (constitution I). */
export function SourceLink({ figure, log }: { figure: Maybe<number>; log: CallLogEntry[] }) {
  if (figure.sources.length === 0) return null;
  return (
    <details className="source">
      <summary aria-label="Show where this number comes from">source</summary>
      <ul>
        {figure.sources.map((s) => {
          const entry = log.find((e) => e.id === s.callId);
          return (
            <li key={s.callId}>
              <code>
                {label(s.source)} {s.endpoint}
              </code>
              <span> · read {new Date(s.asOf).toLocaleString()}</span>
              {entry && Object.keys(entry.params).length > 0 && (
                <div className="params">
                  {Object.entries(entry.params)
                    .map(([k, v]) => `${k}=${v.length > 48 ? `${v.slice(0, 45)}...` : v}`)
                    .join(" ")}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function label(source: string): string {
  return (
    { coingecko: "CoinGecko", jupiter: "Jupiter", "solana-rpc": "Solana RPC" }[source] ?? source
  );
}
