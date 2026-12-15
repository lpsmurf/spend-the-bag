"use client";

import dynamic from "next/dynamic";
import type { Prefill } from "../../lib/deeplink";
import s from "./landing.module.css";

// The app card pulls in the wallet adapter and holdings stack; load it after the landing
// paints so first-time visitors don't pay for it up front. The skeleton holds the hero space.
const AppCard = dynamic(() => import("./AppCard").then((m) => m.AppCard), {
  ssr: false,
  loading: () => (
    <div id="app" className={s.appCard} style={{ minHeight: 380 }} aria-hidden="true" />
  ),
});

export function AppCardLazy({
  sampleAvailable,
  prefill,
}: {
  sampleAvailable: boolean;
  prefill: Prefill | null;
}) {
  return <AppCard sampleAvailable={sampleAvailable} prefill={prefill} />;
}
