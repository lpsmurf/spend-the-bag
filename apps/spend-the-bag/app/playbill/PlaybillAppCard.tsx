"use client";

import { useEffect } from "react";
import type { Prefill } from "../../lib/deeplink";
import { HoldingsView } from "../HoldingsView";
import p from "./playbill.module.css";

export function PlaybillAppCard({
  sampleAvailable,
  prefill,
}: {
  sampleAvailable: boolean;
  prefill: Prefill | null;
}) {
  useEffect(() => {
    if (prefill) document.getElementById("app")?.scrollIntoView({ block: "start" });
  }, [prefill]);

  return (
    <section id="app" className={p.appFrame} aria-labelledby="app-title">
      <div className={p.appHeaderBar}>
        <h2 id="app-title" className={p.appTitle}>
          Your bag
        </h2>
        <span className={p.appStamp}>Live Valuation</span>
      </div>
      <HoldingsView sampleAvailable={sampleAvailable} prefill={prefill} />
    </section>
  );
}
