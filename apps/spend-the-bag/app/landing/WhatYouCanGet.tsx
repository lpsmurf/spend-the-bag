import { CHARITIES } from "../../lib/charities";
import { GiftIcon, HeartIcon, PhoneIcon, SimIcon } from "./icons";
import s from "./landing.module.css";

export function WhatYouCanGet() {
  const charity = CHARITIES[0];
  return (
    <section className={`${s.section} ${s.band}`} aria-labelledby="get-title">
      <div className={s.container}>
        <h2 id="get-title" className={s.h2}>
          What you can get
        </h2>
        <ul className={`${s.grid4} ${s.plain}`}>
          <li className={s.card}>
            <span className={s.icon}>
              <GiftIcon />
            </span>
            <h3 className={s.h3}>Gift cards</h3>
            <p className={s.cardText}>Cards for shops, games and streaming, paid from your bag.</p>
          </li>
          <li className={s.card}>
            <span className={s.icon}>
              <PhoneIcon />
            </span>
            <h3 className={s.h3}>Phone top-ups</h3>
            <p className={s.cardText}>Add credit to a prepaid number.</p>
          </li>
          <li className={s.card}>
            <span className={s.icon}>
              <SimIcon />
            </span>
            <h3 className={s.h3}>eSIMs</h3>
            <p className={s.cardText}>Data plans for travel, delivered as a code.</p>
          </li>
          <li className={s.card}>
            <span className={s.icon}>
              <HeartIcon />
            </span>
            <h3 className={s.h3}>Give</h3>
            {charity ? (
              <p className={s.cardText}>
                {charity.name}, campaign {charity.campaign}.{" "}
                <a href={charity.sourceUrls[0] ?? charity.url} rel="noopener noreferrer">
                  See the sources
                </a>
                .
              </p>
            ) : (
              <p className={s.cardText}>Send USDC to a listed charity.</p>
            )}
          </li>
        </ul>
        <p className={s.note}>
          Products and prices come from Cryptorefills. When the live catalog is off the app shows a
          demo list and payment stays off.
        </p>
      </div>
    </section>
  );
}
