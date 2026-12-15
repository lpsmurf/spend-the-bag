import { MAX_GIVE_USDC, MIN_GIVE_USDC } from "../../lib/charities";
import { MAX_FEE_BPS } from "../../lib/fees";
import { MAX_ORDER_USDC } from "../../lib/limits";
import { CheckIcon } from "./icons";
import s from "./landing.module.css";

export function Safety() {
  const feePct = MAX_FEE_BPS / 100;
  const items = [
    "The app never asks for a seed phrase and never holds a key.",
    "Every transaction is shown in plain words before your wallet opens.",
    `A fee of up to ${feePct}% is shown as its own line. It rounds down, and there is none when no fee wallet is set.`,
    `Orders are capped at ${MAX_ORDER_USDC} USDC.`,
    `Gifts of ${MIN_GIVE_USDC} to ${MAX_GIVE_USDC} USDC go only to listed charities with public sources.`,
    "Each payment or donation needs a fraction of a cent in SOL for the network fee.",
  ];
  return (
    <section id="safety" className={s.section} aria-labelledby="safety-title">
      <div className={s.container}>
        <h2 id="safety-title" className={s.h2}>
          Your keys stay yours
        </h2>
        <ul className={`${s.checks} ${s.plain}`}>
          {items.map((t) => (
            <li key={t}>
              <span className={s.checkIcon}>
                <CheckIcon />
              </span>
              <span>{t}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
