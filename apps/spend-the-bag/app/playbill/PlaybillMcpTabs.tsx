"use client";

import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { McpTab } from "../landing/mcp";
import p from "./playbill.module.css";

function PlaybillCopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: "copied" | "failed" = "failed";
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
      <button type="button" className={p.mcpCopyBtn} onClick={copy} aria-label={label}>
        {state === "copied" ? "Copied" : "Copy"}
      </button>
      <span className={p.srOnly} role="status" aria-live="polite">
        {state === "copied" ? "Copied to clipboard." : ""}
      </span>
      {state === "failed" ? (
        <span className={p.mcpCopyFail} role="status" aria-live="polite">
          Copy is not available here. Select the text and copy it.
        </span>
      ) : null}
    </>
  );
}

export function PlaybillMcpTabs({ tabs }: { tabs: McpTab[] }) {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const last = tabs.length - 1;
    let next: number;
    if (e.key === "ArrowRight") next = i === last ? 0 : i + 1;
    else if (e.key === "ArrowLeft") next = i === 0 ? last : i - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else return;
    e.preventDefault();
    setActive(next);
    refs.current[next]?.focus();
  }

  return (
    <div className={p.mcpTabsBox}>
      <div role="tablist" aria-label="Where to add the server" className={p.mcpTablist}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`playbill-mcp-tab-${t.id}`}
            aria-selected={active === i}
            aria-controls={`playbill-mcp-panel-${t.id}`}
            tabIndex={active === i ? 0 : -1}
            className={p.mcpTab}
            onClick={() => setActive(i)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t, i) => (
        <div
          key={t.id}
          role="tabpanel"
          id={`playbill-mcp-panel-${t.id}`}
          aria-labelledby={`playbill-mcp-tab-${t.id}`}
          hidden={active !== i}
          className={p.mcpPanel}
        >
          <p className={p.mcpPanelIntro}>{t.intro}</p>
          {t.blocks.map((b) => (
            <div key={b.label} className={p.mcpCodeCard}>
              <div className={p.mcpCodeBar}>
                <span className={p.mcpCodeLabel}>{b.label}</span>
                <PlaybillCopyButton text={b.code} label={b.copyLabel} />
              </div>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code block must be keyboard reachable */}
              <pre className={p.mcpPre} tabIndex={0}>
                <code>{b.code}</code>
              </pre>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
