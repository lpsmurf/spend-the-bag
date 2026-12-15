import { BagGlyph } from "./icons";
import s from "./landing.module.css";
import { APP_PATH, REPO_URL } from "./links";

export function Footer() {
  return (
    <footer className={s.footer}>
      <div className={s.container}>
        <div className={s.footerGrid}>
          <div>
            <p className={s.wordmark}>
              <BagGlyph size={22} />
              <span>Spend the Bag</span>
            </p>
            <p className={s.meta}>A HFSP Labs project</p>
          </div>
          <nav aria-label="Footer" className={s.footerLinks}>
            <a href={APP_PATH}>Check your bag</a>
            <a href="/points">DUST points</a>
            <a href={REPO_URL} rel="noopener noreferrer">
              Source code
            </a>
            <a href="mailto:info@hfsp.xyz">info@hfsp.xyz</a>
          </nav>
        </div>
        <div className={s.attribution}>
          <p>
            <a href="https://www.coingecko.com/en/api" rel="noopener noreferrer">
              Data provided by CoinGecko
            </a>
            {" · "}
            <a href="https://www.geckoterminal.com" rel="noopener noreferrer">
              On-chain data provided by GeckoTerminal
            </a>
          </p>
          <p>Built for the CoinGecko × Superteam Long Tail hackathon.</p>
        </div>
      </div>
    </footer>
  );
}
