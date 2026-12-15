"use client";

import { useEffect, useRef, useState } from "react";
import s from "./mcp.module.css";

type State = "idle" | "copied" | "failed";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<State>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: State = "failed";
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        next = "copied";
      }
    } catch {
      next = "failed";
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), next === "copied" ? 2000 : 5000);
  }

  return (
    <>
      <button type="button" className={s.copy} onClick={copy} aria-label={label}>
        {state === "copied" ? "Copied" : "Copy"}
      </button>
      <span className={s.srOnly} role="status" aria-live="polite">
        {state === "copied" ? "Copied to clipboard." : ""}
      </span>
      {state === "failed" ? (
        <span className={s.copyFail} role="status" aria-live="polite">
          Copy is not available here. Select the text and copy it.
        </span>
      ) : null}
    </>
  );
}
