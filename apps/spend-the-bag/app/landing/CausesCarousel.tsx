"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import c from "./causes.module.css";
import {
  type FeaturedView,
  OTHERS_BADGE,
  OTHERS_CHECKED,
  OTHERS_NOTE,
  type OtherCause,
} from "./causesData";
import Carousel from "./vendor/react-bits/Carousel";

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
    <div className={`${c.cover} ${featured ? c.coverFeatured : ""}`} aria-hidden="true">
      <span className={c.monogram}>{monogram}</span>
      {image ? (
        // If the file ever goes missing the monogram underneath stays visible.
        <Image
          className={`${c.coverImg} ${imageFit === "contain" ? c.coverImgFit : ""}`}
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
    <article className={`${c.slide} ${c.featured}`}>
      <Cover image={f.image} monogram="SS" featured />
      <div className={c.body}>
        <span className={`${c.badge} ${c.badgeApp}`}>{f.badge}</span>
        <h3 className={c.title}>{f.name}</h3>
        <p className={c.campaign}>{f.campaign}</p>
        <p className={c.text}>{f.text}</p>
        <p className={c.wallet}>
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
        <div className={c.actions}>
          <a className={c.primary} href={f.giveHref}>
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
    <article className={c.slide}>
      <Cover image={o.image} imageFit={o.imageFit} monogram={initials(o.name)} />
      <div className={c.body}>
        <span className={`${c.badge} ${inApp ? c.badgeApp : ""}`}>
          {inApp ? "In the app" : OTHERS_BADGE}
        </span>
        <h3 className={c.title}>{o.name}</h3>
        {o.campaign ? <p className={c.campaign}>{o.campaign}</p> : null}
        <p className={c.text}>
          {inApp
            ? o.asset === "SOL"
              ? "SOL-only donation: the app swaps your tokens to SOL and sends it to the wallet the charity publishes."
              : "The app sends USDC (a dollar-pegged token, so 10 USDC is about $10) to the wallet the charity publishes."
            : OTHERS_NOTE}
        </p>
        <dl className={c.facts}>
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
        <div className={c.actions}>
          {inApp ? (
            <a className={c.primary} href={o.giveHref}>
              Give in the app
            </a>
          ) : null}
          <a href={o.url} target="_blank" rel="noopener noreferrer">
            Their donation page<span className={c.srOnly}> (opens in a new tab)</span>
          </a>
        </div>
      </div>
    </article>
  );
}

export function CausesCarousel({
  featured,
  others,
}: {
  featured: FeaturedView;
  others: readonly OtherCause[];
}) {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [narrow, setNarrow] = useState(false);
  const [userPaused, setUserPaused] = useState(false);

  useEffect(() => {
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const small = window.matchMedia("(max-width: 639px)");
    const sync = () => {
      setTheme(dark.matches ? "dark" : "light");
      setNarrow(small.matches);
    };
    sync();
    dark.addEventListener("change", sync);
    small.addEventListener("change", sync);
    return () => {
      dark.removeEventListener("change", sync);
      small.removeEventListener("change", sync);
    };
  }, []);

  const items = [
    <FeaturedSlide key="featured" f={featured} />,
    ...others.map((o) => <OtherSlide key={o.url} o={o} />),
  ];

  return (
    <div className={c.wrap}>
      <Carousel
        items={items}
        baseWidth={narrow ? "100%" : 820}
        aspectRatio={narrow ? 0.66 : 1.8}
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
        theme={theme}
        radius={12}
      />
      <button
        type="button"
        className={c.pause}
        aria-pressed={userPaused}
        onClick={() => setUserPaused((p) => !p)}
      >
        {userPaused ? "Play the causes" : "Pause the causes"}
      </button>
    </div>
  );
}
