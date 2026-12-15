"use client";

import { useEffect, useRef } from "react";
import { MAX_GIVE_USDC, MIN_GIVE_USDC } from "../../lib/charities";
import { FEATURED } from "./causesData";
import p from "./givePopup.module.css";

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
    // Private mode: the popup may show again on reload. Acceptable.
  }
}

export function GivePopup() {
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
      // No popup over a deep link, while the visitor is typing, or over another dialog.
      if (window.location.hash) return;
      const active = document.activeElement;
      if (active?.matches("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector("dialog[open]")) return;
      // Never pitch over a plan being built or paid, and only after the app has
      // loaded a wallet's holdings once (data-state="ready" on .holdings).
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
            // Hero scrolled out of view upwards, not merely below the fold on load.
            if (entry && !entry.isIntersecting && entry.boundingClientRect.bottom < 0) tryOpen();
          })
        : null;
    observer?.observe(hero as Element);
    window.addEventListener("scroll", onScroll, { passive: true });
    timer = window.setTimeout(tryOpen, DELAY_MS);
    return stop;
  }, []);

  const close = () => ref.current?.close();

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users have Esc and the Close button
    <dialog
      ref={ref}
      className={p.dialog}
      aria-labelledby="give-popup-title"
      aria-describedby="give-popup-text"
      onClose={() => {
        returnFocus.current?.focus();
        returnFocus.current = null;
      }}
      // Esc is handled natively by showModal(). The click is a pointer-only shortcut for Close.
      onClick={(e) => {
        // A click on the backdrop lands on the dialog element itself, not on its content.
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={p.panel}>
        <button type="button" className={p.x} aria-label="Close" onClick={close}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <p className={p.label}>Featured cause</p>
        <h2 id="give-popup-title" className={p.title}>
          Help families in Barič
        </h2>
        <p id="give-popup-text" className={p.text}>
          {FEATURED.text}
        </p>
        <p className={p.note}>
          Gifts from {MIN_GIVE_USDC} to {MAX_GIVE_USDC} USDC, sent straight to the charity's
          published wallet. You approve it in your own wallet.
        </p>
        <div className={p.actions}>
          <a className={p.primary} href={FEATURED.giveHref}>
            Give to Barič
          </a>
          <button type="button" className={p.secondary} onClick={close}>
            Not now
          </button>
        </div>
      </div>
    </dialog>
  );
}
