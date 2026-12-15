"use client";

import { type KeyboardEvent, useRef, useState } from "react";
import { CopyButton } from "./CopyButton";
import type { McpTab } from "./mcp";
import s from "./mcp.module.css";

export function McpTabs({ tabs }: { tabs: McpTab[] }) {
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
    <div className={s.tabs}>
      <div role="tablist" aria-label="Where to add the server" className={s.tablist}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`mcp-tab-${t.id}`}
            aria-selected={active === i}
            aria-controls={`mcp-panel-${t.id}`}
            tabIndex={active === i ? 0 : -1}
            className={s.tab}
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
          id={`mcp-panel-${t.id}`}
          aria-labelledby={`mcp-tab-${t.id}`}
          hidden={active !== i}
          className={s.panel}
        >
          <p className={s.panelIntro}>{t.intro}</p>
          {t.blocks.map((b) => (
            <div key={b.label} className={s.code}>
              <div className={s.codeBar}>
                <span className={s.codeLabel}>{b.label}</span>
                <CopyButton text={b.code} label={b.copyLabel} />
              </div>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable code region must be keyboard reachable */}
              <pre className={s.pre} tabIndex={0}>
                <code>{b.code}</code>
              </pre>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
