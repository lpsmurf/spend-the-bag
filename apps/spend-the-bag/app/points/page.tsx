import type { Metadata } from "next";
import { BagGlyph } from "../landing/icons";
import s from "../landing/landing.module.css";
import { Providers } from "../providers";
import { PointsView } from "./PointsView";

export const dynamic = "force-dynamic";

// A signed-in user's own points: nothing to index, and the title must differ from the home page.
export const metadata: Metadata = {
  title: "Your DUST points",
  robots: { index: false, follow: false },
};

export default function Points() {
  return (
    <Providers>
      <div className={`${s.landing} app-shell`}>
        <a className={s.skip} href="#main">
          Skip to content
        </a>
        <header className={s.header}>
          <div className={`${s.container} ${s.headerRow}`}>
            <a href="/" className={s.wordmark} aria-label="Spend the Bag home">
              <BagGlyph size={24} />
              <span>Spend the Bag</span>
            </a>
          </div>
        </header>
        <main id="main" className={s.main}>
          <h1 className={s.h1}>Your DUST points</h1>
          <p className={s.sub}>
            Points for using Spend the Bag; no promise of value.{" "}
            <a href="/#app">Back to your tokens</a>
          </p>
          <PointsView />
        </main>
      </div>
    </Providers>
  );
}
