import type { Prefill } from "../../lib/deeplink";
import { AppCardLazy } from "./AppCardLazy";
import s from "./landing.module.css";
import { WalletButton } from "./WalletButton";

export function Hero({
  sampleAvailable,
  prefill,
}: {
  sampleAvailable: boolean;
  prefill: Prefill | null;
}) {
  return (
    <section className={s.hero} aria-labelledby="hero-title">
      <div className={`${s.container} ${s.heroGrid}`}>
        <div>
          <p className={s.eyebrow}>Solana · CoinGecko data</p>
          <h1 id="hero-title" className={s.h1}>
            Turn leftover Solana tokens into gift cards, top-ups and eSIMs
          </h1>
          <p className={s.sub}>
            See what every token in your wallet is really worth in your own money, then spend it on
            a gift card or give it to a cause. You approve every step in your own wallet.
          </p>
          <div className={s.actions}>
            <WalletButton />
            <a href="#how" className={s.btnSecondary}>
              How it works
            </a>
          </div>
          <p className={s.trust}>
            Non-custodial · Prices from CoinGecko · Swaps by Jupiter · Cards by Cryptorefills
          </p>
        </div>
        <AppCardLazy sampleAvailable={sampleAvailable} prefill={prefill} />
      </div>
    </section>
  );
}
