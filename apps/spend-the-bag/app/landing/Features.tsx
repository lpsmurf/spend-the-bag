import { CURRENCIES } from "../../lib/currency";
import { GiftIcon, GlobeIcon, HeartIcon, LinkIcon, ScaleIcon, ShieldIcon } from "./icons";
import s from "./landing.module.css";

const FEATURES = [
  {
    icon: <ScaleIcon />,
    title: "Real value after slippage",
    text: "Each token is priced by what a swap would actually return, not by a headline price.",
  },
  {
    icon: <GlobeIcon />,
    title: "Your own money",
    text: `Values show in ${CURRENCIES.length} currencies, so you read the bag in the money you use.`,
  },
  {
    icon: <LinkIcon />,
    title: "Every number has a source",
    text: "Prices and pools link back to CoinGecko and GeckoTerminal so you can check them.",
  },
  {
    icon: <GiftIcon />,
    title: "Gift cards, top-ups and eSIMs",
    text: "Spend leftover tokens on products from the Cryptorefills catalog.",
  },
  {
    icon: <HeartIcon />,
    title: "Give to a verified cause",
    text: "Send USDC to a listed charity whose wallet is published by the charity itself.",
  },
  {
    icon: <ShieldIcon />,
    title: "Non-custodial",
    text: "The app prepares transactions and your wallet signs them. It never holds your keys.",
  },
];

export function Features() {
  return (
    <section className={s.section} aria-labelledby="features-title">
      <div className={s.container}>
        <h2 id="features-title" className={s.h2}>
          What the app does
        </h2>
        <ul className={`${s.grid3} ${s.plain}`}>
          {FEATURES.map((f) => (
            <li key={f.title} className={s.feature}>
              <span className={s.icon}>{f.icon}</span>
              <h3 className={s.h3}>{f.title}</h3>
              <p className={s.cardText}>{f.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
