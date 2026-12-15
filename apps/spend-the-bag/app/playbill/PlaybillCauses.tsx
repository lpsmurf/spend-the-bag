"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import {
  type FeaturedView,
  OTHERS_BADGE,
  OTHERS_CHECKED,
  OTHERS_NOTE,
  type OtherCause,
} from "../landing/causesData";
import Carousel from "../landing/vendor/react-bits/Carousel";
import p from "./playbill.module.css";

function initials(name: string): string {
  const words = name
    .replace(/\(.*?\)/g, "")
    .split(/[\s,]+/)
    .filter((w) => /^[A-Za-z]/.test(w) && !/^(of|the|for|inc\.?|usa)$/i.test(w));
  return words
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
}

function host(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

function toPlaybillHref(href: string): string {
  return href;
}

function Cover({
  image,
  imageFit,
  monogram,
  featured = false,
}: {
  image?: string;
  imageFit?: "contain";
  monogram: string;
  featured?: boolean;
}) {
  return (
    <div className={`${p.causeCover} ${featured ? p.causeCoverFeatured : ""}`} aria-hidden="true">
      <span className={p.causeMonogram}>{monogram}</span>
      {image ? (
        <Image
          className={`${p.causeCoverImg} ${imageFit === "contain" ? p.causeCoverImgFit : ""}`}
          src={image}
          alt=""
          fill
          sizes="(max-width: 700px) 96vw, 780px"
          onError={(e) => e.currentTarget.remove()}
        />
      ) : null}
    </div>
  );
}

function FeaturedSlide({ f }: { f: FeaturedView }) {
  return (
    <article className={`${p.causeSlide} ${p.causeFeatured}`}>
      <Cover image={f.image} monogram="SS" featured />
      <div className={p.causeBody}>
        <span className={`${p.causeBadge} ${p.causeBadgeApp}`}>{f.badge}</span>
        <h3 className={p.causeTitle}>{f.name}</h3>
        <p className={p.causeCampaign}>{f.campaign}</p>
        <p className={p.causeText}>{f.text}</p>
        <p className={p.causeWallet}>
          <code>{f.walletShort}</code> Wallet published by the charity:{" "}
          {f.sourceUrls.map((u, i) => (
            <span key={u}>
              {i > 0 ? ", " : ""}
              <a href={u} target="_blank" rel="noopener noreferrer">
                {host(u)}
              </a>
            </span>
          ))}
        </p>
        <div className={p.causeActions}>
          <a className={p.causePrimary} href={toPlaybillHref(f.giveHref)}>
            Give in the app
          </a>
          <a href={f.campaignUrl} target="_blank" rel="noopener noreferrer">
            Campaign page
          </a>
          <a href={f.collabUrl} target="_blank" rel="noopener noreferrer">
            Collaboration post
          </a>
        </div>
      </div>
    </article>
  );
}

function OtherSlide({ o }: { o: OtherCause }) {
  const inApp = o.giveHref !== undefined;
  return (
    <article className={p.causeSlide}>
      <Cover image={o.image} imageFit={o.imageFit} monogram={initials(o.name)} />
      <div className={p.causeBody}>
        <span className={`${p.causeBadge} ${inApp ? p.causeBadgeApp : ""}`}>
          {inApp ? "In the app" : OTHERS_BADGE}
        </span>
        <h3 className={p.causeTitle}>{o.name}</h3>
        {o.campaign ? <p className={p.causeCampaign}>{o.campaign}</p> : null}
        <p className={p.causeText}>
          {inApp
            ? o.asset === "SOL"
              ? "SOL-only donation: the app swaps your tokens to SOL and sends it to the wallet the charity publishes."
              : "The app sends USDC (a dollar-pegged token, so 10 USDC is about $10) to the wallet the charity publishes."
            : OTHERS_NOTE}
        </p>
        <dl className={p.causeFacts}>
          <dt>Evidence</dt>
          <dd>
            {o.asset === "USDC"
              ? "USDC is listed on the organisation's own donation page"
              : "SOL is listed on the organisation's own donation page"}
          </dd>
          <dt>Source</dt>
          <dd>{host(o.url)}</dd>
          <dt>Checked</dt>
          <dd>{OTHERS_CHECKED}</dd>
        </dl>
        <div className={p.causeActions}>
          {inApp && o.giveHref ? (
            <a className={p.causePrimary} href={toPlaybillHref(o.giveHref)}>
              Give in the app
            </a>
          ) : null}
          <a href={o.url} target="_blank" rel="noopener noreferrer">
            Their donation page<span className={p.srOnly}> (opens in a new tab)</span>
          </a>
        </div>
      </div>
    </article>
  );
}

export function PlaybillCauses({
  featured,
  others,
}: {
  featured: FeaturedView;
  others: readonly OtherCause[];
}) {
  const [narrow, setNarrow] = useState(false);
  const [userPaused, setUserPaused] = useState(false);

  useEffect(() => {
    const small = window.matchMedia("(max-width: 639px)");
    const sync = () => setNarrow(small.matches);
    sync();
    small.addEventListener("change", sync);
    return () => small.removeEventListener("change", sync);
  }, []);

  const items = [
    <FeaturedSlide key="featured" f={featured} />,
    ...others.map((o) => <OtherSlide key={o.url} o={o} />),
  ];

  return (
    <div className={p.causesWrap}>
      <Carousel
        items={items}
        baseWidth={narrow ? "100%" : 820}
        aspectRatio={narrow ? 0.66 : 1.78}
        frame={false}
        effect="slide"
        indicator="dots"
        arrows
        loop
        draggable
        autoplay
        autoplayDelay={6000}
        pauseOnHover
        paused={userPaused}
        theme="light"
        radius={2}
      />
      <button
        type="button"
        className={p.causePause}
        aria-pressed={userPaused}
        onClick={() => setUserPaused((prev) => !prev)}
      >
        {userPaused ? "Play the causes" : "Pause the causes"}
      </button>
    </div>
  );
}
