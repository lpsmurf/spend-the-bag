"use client";

import dynamic from "next/dynamic";
import type { Prefill } from "../../lib/deeplink";
import p from "./playbill.module.css";

const PlaybillAppCard = dynamic(() => import("./PlaybillAppCard").then((m) => m.PlaybillAppCard), {
  ssr: false,
  loading: () => (
    <div id="app" className={p.appFrame} style={{ minHeight: 380 }} aria-hidden="true" />
  ),
});

export function PlaybillAppCardLazy({
  sampleAvailable,
  prefill,
}: {
  sampleAvailable: boolean;
  prefill: Prefill | null;
}) {
  return <PlaybillAppCard sampleAvailable={sampleAvailable} prefill={prefill} />;
}
