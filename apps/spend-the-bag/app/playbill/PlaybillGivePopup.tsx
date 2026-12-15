"use client";

import { useEffect, useRef } from "react";
import { MAX_GIVE_USDC, MIN_GIVE_USDC } from "../../lib/charities";
import { FEATURED } from "../landing/causesData";
import p from "./playbill.module.css";

const SEEN_KEY = "stb-give-popup-seen";
const DELAY_MS = 25_000;
const SCROLL_PX = 600;

function seen(): boolean {
  try {
    return sessionStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

function markSeen() {
  try {
    sessionStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Private mode fallback.
  }
}

export function PlaybillGivePopup() {
  const ref = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || seen() || typeof dialog.showModal !== "function") return undefined;

    let done = false;
    let timer = 0;
    const hero = document.querySelector('section[aria-labelledby="hero-title"]');

    const stop = () => {
      window.clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener("scroll", onScroll);
    };

    const tryOpen = () => {
      if (done) return;
      if (window.location.hash) return;
      const active = document.activeElement;
      if (active?.matches("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector("dialog[open]")) return;
      if (document.querySelector(".plan")) return;
      if (!document.querySelector('.holdings[data-state="ready"]')) return;
      done = true;
      stop();
      markSeen();
      returnFocus.current = active instanceof HTMLElement ? active : null;
      dialog.showModal();
    };

    const onScroll = () => {
      if (window.scrollY > SCROLL_PX) tryOpen();
    };
    const observer =
      hero && "IntersectionObserver" in window
        ? new IntersectionObserver(([entry]) => {
            if (entry && !entry.isIntersecting && entry.boundingClientRect.bottom < 0) tryOpen();
          })
        : null;
    observer?.observe(hero as Element);
    window.addEventListener("scroll", onScroll, { passive: true });
    timer = window.setTimeout(tryOpen, DELAY_MS);
    return stop;
  }, []);

  const close = () => ref.current?.close();
  const giveHref = FEATURED.giveHref;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users have Esc and Close button
    <dialog
      ref={ref}
      className={p.popupDialog}
      aria-labelledby="give-popup-title"
      aria-describedby="give-popup-text"
      onClose={() => {
        returnFocus.current?.focus();
        returnFocus.current = null;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={p.popupInner}>
        <button type="button" className={p.popupClose} aria-label="Close" onClick={close}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <p className={p.popupStamp}>Featured cause</p>
        <h2 id="give-popup-title" className={p.popupTitle}>
          Help families in Barič
        </h2>
        <p id="give-popup-text" className={p.popupText}>
          {FEATURED.text}
        </p>
        <p className={p.popupNote}>
          Gifts from {MIN_GIVE_USDC} to {MAX_GIVE_USDC} USDC, sent straight to the charity's
          published wallet. You approve it in your own wallet.
        </p>
        <div className={p.popupActions}>
          <a className={p.ticketBtn} href={giveHref}>
            Give to Barič
          </a>
          <button type="button" className={p.btnSecondary} onClick={close}>
            Not now
          </button>
        </div>
      </div>
    </dialog>
  );
}
