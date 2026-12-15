"use client";

import { useEffect } from "react";
import type { Prefill } from "../../lib/deeplink";
import { HoldingsView } from "../HoldingsView";
import s from "./landing.module.css";

/** The app itself, in the hero. A link with a prefilled choice brings it into view. */
export function AppCard({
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
    <section id="app" className={s.appCard} aria-labelledby="app-title">
      <h2 id="app-title" className={s.appTitle}>
        Your bag
      </h2>
      <HoldingsView sampleAvailable={sampleAvailable} prefill={prefill} />
    </section>
  );
}
