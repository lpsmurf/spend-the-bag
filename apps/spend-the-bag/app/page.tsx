import Image from "next/image";
import { CHARITIES, charityById, MAX_GIVE_USDC, MIN_GIVE_USDC } from "../lib/charities";
import { CURRENCIES } from "../lib/currency";
import { parseDeepLink } from "../lib/deeplink";
import { MAX_FEE_BPS } from "../lib/fees";
import { MAX_ORDER_USDC } from "../lib/limits";
import { FEATURED_ID, featuredView, IN_APP, OTHERS } from "./landing/causesData";
import { FAQ } from "./landing/faqData";
import {
  BagGlyph,
  CheckIcon,
  GiftIcon,
  GlobeIcon,
  HeartIcon,
  LinkIcon,
  PhoneIcon,
  ScaleIcon,
  ShieldIcon,
  SimIcon,
} from "./landing/icons";
import { REPO_URL } from "./landing/links";
import { MCP_EXAMPLE, MCP_STEPS, MCP_TABS, MCP_TOOLS } from "./landing/mcp";
import { PlaybillAppCardLazy } from "./playbill/PlaybillAppCardLazy";
import { PlaybillCauses } from "./playbill/PlaybillCauses";
import { PlaybillGivePopup } from "./playbill/PlaybillGivePopup";
import { PlaybillMcpTabs } from "./playbill/PlaybillMcpTabs";
import { PlaybillWalletButton } from "./playbill/PlaybillWalletButton";
import p from "./playbill/playbill.module.css";
import { Providers } from "./providers";

export const metadata = { alternates: { canonical: "/" } };

export const dynamic = "force-dynamic";

const STEPS = [
  {
    act: "ACT I",
    title: "Check your bag",
    text: "Connect your wallet, or try the sample wallet. Every token is valued and labelled.",
  },
  {
    act: "ACT II",
    title: "Pick a card or a cause",
    text: "Choose a gift card, a phone top-up, an eSIM or a listed charity. The app plans which tokens to sell with a live Jupiter quote.",
  },
  {
    act: "ACT III",
    title: "Approve in your wallet",
    text: "You approve one or two transactions. The card code shows on screen and by email. Donations get an on-chain memo.",
  },
] as const;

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
] as const;

const faqJsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((f) => ({
    "@type": "Question",
    name: f.q,
    acceptedAnswer: { "@type": "Answer", text: f.a },
  })),
}).replace(/</g, "\\u003c");

function StaffHeading({ id, children }: { id: string; children: string }) {
  return (
    <div className={p.staffHeading}>
      <span className={p.staffRules} aria-hidden="true" />
      <h2 id={id} className={p.chapterTitle}>
        {children}
      </h2>
      <span className={p.staffRules} aria-hidden="true" />
    </div>
  );
}

export default async function PlaybillLanding({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sampleAvailable = Boolean(process.env.SAMPLE_WALLET_ADDRESS);
  const q = await searchParams;
  const prefill = parseDeepLink({ get: (k) => (typeof q[k] === "string" ? q[k] : null) });
  const featuredCharity = charityById(FEATURED_ID);
  const firstCharity = CHARITIES[0];
  const feePct = MAX_FEE_BPS / 100;

  const safetyItems = [
    "The app never asks for a seed phrase and never holds a key.",
    "Every transaction is shown in plain words before your wallet opens.",
    `A fee of up to ${feePct}% is shown as its own line. It rounds down, and there is none when no fee wallet is set.`,
    `Orders are capped at ${MAX_ORDER_USDC} USDC.`,
    `Gifts of ${MIN_GIVE_USDC} to ${MAX_GIVE_USDC} USDC go only to listed charities with public sources.`,
    "Each payment or donation needs a fraction of a cent in SOL for the network fee.",
  ];

  return (
    <Providers>
      <div className={p.playbill}>
        <a className={p.skip} href="#main">
          Skip to content
        </a>

        {/* Top Playbill Header sitting directly above the inked poster stage */}
        <header className={p.header}>
          <div className={p.headerInner}>
            <a href="/" className={p.wordmark} aria-label="Spend the Bag home">
              <span className={p.stampSeal}>
                <BagGlyph size={19} />
              </span>
              <span className={p.wordmarkText}>Spend the Bag</span>
            </a>
            <nav className={p.nav} aria-label="Sections">
              <a href="#causes">Causes</a>
              <a href="#how">How it works</a>
              <a href="#safety">Safety</a>
              <a href="#claude">Use with Claude</a>
              <a href="#faq">FAQ</a>
            </nav>
            <PlaybillWalletButton compact />
          </div>
        </header>

        {/* Continuous Double-Inked Poster Stage */}
        <div className={p.posterStage}>
          <div className={p.posterBorderOverlay} aria-hidden="true" />
          <main id="main" className={p.main}>
            {/* Chapter 1: Hero + Fairy Dust Mascot + Double-Matted Bag Console */}
            <section className={p.hero} aria-labelledby="hero-title">
              <div className={`${p.chapterInner} ${p.heroGrid}`}>
                <div>
                  <h1 id="hero-title" className={p.h1}>
                    Turn leftover Solana tokens into gift cards, top-ups and eSIMs
                  </h1>
                  <p className={p.heroSub}>
                    See what every token in your wallet is really worth after slippage, then spend
                    it on a card or a verified cause.
                  </p>
                  <div className={p.heroActions}>
                    <PlaybillWalletButton />
                    <a href="#how" className={p.btnSecondary}>
                      How it works
                    </a>
                  </div>

                  <div className={p.mascotSpot}>
                    <div className={p.mascotArtWrap}>
                      <Image
                        className={p.mascotImg}
                        src="/fairy-dust/fairy-dust-hero.jpg"
                        alt="Fairy Dust, our 1930s cartoon sprite carrying a canvas bag of spare tokens and sprinkling golden star coins"
                        width={272}
                        height={272}
                        priority
                      />
                    </div>
                    <div>
                      <p className={p.mascotName}>Meet Fairy Dust</p>
                      <p className={p.mascotBio}>
                        Keeper of forgotten wallet tokens. Fairy Dust sorts liquid holdings from
                        thin pools and sweeps spare change into real-world treats or verified gifts.
                      </p>
                    </div>
                  </div>
                </div>

                <PlaybillAppCardLazy sampleAvailable={sampleAvailable} prefill={prefill} />
              </div>
            </section>

            {/* Theatrical Playbill Ribbon Banner */}
            <div className={p.ribbonBanner}>
              <p className={p.ribbonText}>
                Non-custodial · Grounded CoinGecko prices · Swaps by Jupiter · Cards by
                Cryptorefills
              </p>
            </div>

            {/* Chapter 2: Causes on Solana (Pastel Celadon Mint — DLC Chapter) */}
            {featuredCharity ? (
              <section id="causes" className={p.causesChapter} aria-labelledby="causes-title">
                <div className={p.chapterInner}>
                  <StaffHeading id="causes-title">Causes on Solana</StaffHeading>
                  <p className={p.chapterLead}>
                    Give what your tokens are worth. These campaigns are built into the app, and the
                    rest list SOL on their own donation pages.
                  </p>
                  <PlaybillCauses
                    featured={featuredView(featuredCharity)}
                    others={[...IN_APP, ...OTHERS]}
                  />
                </div>
              </section>
            ) : null}

            {/* Chapter 3: How It Works (Pastel Butter-Marigold 3-Act Strip) */}
            <section id="how" className={p.howChapter} aria-labelledby="how-title">
              <div className={p.chapterInner}>
                <StaffHeading id="how-title">How it works</StaffHeading>
                <ol className={p.actsList}>
                  {STEPS.map((step) => (
                    <li key={step.title} className={p.actTicket}>
                      <span className={p.actMedallion}>{step.act}</span>
                      <h3 className={p.actTitle}>{step.title}</h3>
                      <p className={p.actText}>{step.text}</p>
                    </li>
                  ))}
                </ol>
                <div className={p.goldSealRow}>
                  <div className={p.goldSeal}>
                    <span className={p.goldSealStar} aria-hidden="true">
                      ★
                    </span>
                    <span className={p.goldSealLabel}>
                      Fairy Dust Gold Seal · Every price traces to its live CoinGecko or Jupiter
                      call
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* Chapter 4: What the App Does (2-Column Broadsheet Newspaper Ledger) */}
            <section className={p.featuresChapter} aria-labelledby="features-title">
              <div className={p.chapterInner}>
                <StaffHeading id="features-title">What the app does</StaffHeading>
                <ul className={p.ledgerGrid}>
                  {FEATURES.map((f) => (
                    <li key={f.title} className={p.ledgerCell}>
                      <span className={p.ledgerIconBox}>{f.icon}</span>
                      <div>
                        <h3 className={p.ledgerTitle}>{f.title}</h3>
                        <p className={p.ledgerText}>{f.text}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            {/* Chapter 5: What You Can Get + Fairy Dust Prize Counter (Pastel Sky-Cel) */}
            <section className={p.catalogChapter} aria-labelledby="get-title">
              <div className={p.chapterInner}>
                <StaffHeading id="get-title">What you can get</StaffHeading>

                <div className={p.prizeBanner}>
                  <div className={p.prizeCompanionWrap}>
                    <Image
                      className={p.mascotImg}
                      src="/fairy-dust/fairy-dust-companion.jpg"
                      alt="Fairy Dust winking beside vintage prize tickets and a glass jar of star coins"
                      width={280}
                      height={280}
                    />
                  </div>
                  <div>
                    <h3 className={p.prizeBannerTitle}>Fairy Dust's Prize &amp; Points Counter</h3>
                    <p className={p.prizeBannerText}>
                      Redeem spendable tokens at the counter below, or check your wallet's on-chain
                      DUST points tally (points carry no promise of monetary value).
                    </p>
                  </div>
                  <a href="/points" className={p.btnSecondary}>
                    Check DUST points
                  </a>
                </div>

                <ul className={p.prizeStrip}>
                  <li className={p.prizeCard}>
                    <div className={p.prizeCardTop}>
                      <GiftIcon />
                      <h3>Gift cards</h3>
                    </div>
                    <p className={p.prizeCardBody}>
                      Cards for shops, games and streaming, paid from your bag.
                    </p>
                  </li>
                  <li className={p.prizeCard}>
                    <div className={p.prizeCardTop}>
                      <PhoneIcon />
                      <h3>Phone top-ups</h3>
                    </div>
                    <p className={p.prizeCardBody}>Add credit to a prepaid number.</p>
                  </li>
                  <li className={p.prizeCard}>
                    <div className={p.prizeCardTop}>
                      <SimIcon />
                      <h3>eSIMs</h3>
                    </div>
                    <p className={p.prizeCardBody}>Data plans for travel, delivered as a code.</p>
                  </li>
                  <li className={p.prizeCard}>
                    <div className={p.prizeCardTop}>
                      <HeartIcon />
                      <h3>Give</h3>
                    </div>
                    {firstCharity ? (
                      <p className={p.prizeCardBody}>
                        {firstCharity.name}, campaign {firstCharity.campaign}.{" "}
                        <a
                          href={firstCharity.sourceUrls[0] ?? firstCharity.url}
                          rel="noopener noreferrer"
                        >
                          See the sources
                        </a>
                        .
                      </p>
                    ) : (
                      <p className={p.prizeCardBody}>Send USDC to a listed charity.</p>
                    )}
                  </li>
                </ul>
                <p className={p.catalogNote}>
                  Products and prices come from Cryptorefills. When the live catalog is off the app
                  shows a demo list and payment stays off.
                </p>
              </div>
            </section>

            {/* Chapter 6: Safety Charter (Pastel Vintage Blush-Coral) */}
            <section id="safety" className={p.safetyChapter} aria-labelledby="safety-title">
              <div className={`${p.chapterInner} ${p.safetyLayout}`}>
                <div className={p.safetyIntro}>
                  <h2 id="safety-title" className={p.chapterTitle}>
                    Your keys stay yours
                  </h2>
                  <p>
                    Agents and servers prepare unsigned quotes. Only your own Solana wallet can
                    approve and sign a swap, purchase, or charitable transfer.
                  </p>
                  <div className={p.waxSeal}>
                    <ShieldIcon />
                    <span>Wallet-Signed Only</span>
                  </div>
                </div>
                <ul className={p.safetySheet}>
                  {safetyItems.map((item) => (
                    <li key={item} className={p.safetyRow}>
                      <span className={p.safetyCheck}>
                        <CheckIcon />
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            {/* Chapter 7: Use It from Claude (Deep Inkwell Plum Playbill Chapter) */}
            <section id="claude" className={p.mcpChapter} aria-labelledby="claude-title">
              <div className={p.chapterInner}>
                <div className={p.mcpOrnamentRule} aria-hidden="true" />
                <div className={p.mcpHeadingWrap}>
                  <StaffHeading id="claude-title">Use it from Claude</StaffHeading>
                </div>
                <p className={p.mcpLead}>
                  Claude prepares, you sign. The MCP server checks a wallet, plans a purchase or a
                  donation and hands you a link to the app with the plan filled in. It never holds a
                  key, signs or broadcasts anything.
                </p>

                <ol className={p.mcpSteps}>
                  {MCP_STEPS.map((step, i) => (
                    <li key={step} className={p.mcpStep}>
                      <span className={p.mcpStepNo}>{String(i + 1).padStart(2, "0")}</span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
                <p className={p.mcpNote}>
                  The server runs on your machine from a clone of the repo and needs a CoinGecko Pro
                  key. Replace /path/to/long-tail with where you cloned it.
                </p>

                <PlaybillMcpTabs tabs={MCP_TABS} />

                <h3 className={p.mcpSubheading}>Tools</h3>
                <div className={p.mcpTableWrap}>
                  <table className={p.mcpTable}>
                    <thead>
                      <tr>
                        <th scope="col">Tool</th>
                        <th scope="col">Arguments</th>
                        <th scope="col">What it does</th>
                      </tr>
                    </thead>
                    <tbody>
                      {MCP_TOOLS.map((t) => (
                        <tr key={t.name}>
                          <th scope="row">
                            <code>{t.name}</code>
                          </th>
                          <td>
                            <code>{t.args}</code>
                          </td>
                          <td>{t.does}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className={p.mcpNote}>
                  Every amount carries the CoinGecko, Jupiter or RPC call it came from, like the
                  app. A prepare link has no wallet, address or recipient in it. You connect your
                  own wallet and review the plan again before you approve.
                </p>

                <h3 className={p.mcpSubheading}>Example</h3>
                <p className={p.mcpNote}>
                  An illustration with a made-up wallet and made-up figures. Real answers carry the
                  call each number came from.
                </p>
                <ul className={p.mcpChat} aria-label="Example conversation">
                  {MCP_EXAMPLE.map((m, i) => (
                    <li
                      // biome-ignore lint/suspicious/noArrayIndexKey: static dialogue order
                      key={i}
                      className={m.who === "You" ? p.mcpMsgYou : p.mcpMsgClaude}
                    >
                      <span className={p.mcpWho}>{m.who}</span>
                      {m.tools ? (
                        <span className={p.mcpToolsUsed}>{m.tools.join(", ")}</span>
                      ) : null}
                      <p className={p.mcpMsgText}>{m.text}</p>
                    </li>
                  ))}
                </ul>
                <div className={p.mcpOrnamentRuleBottom} aria-hidden="true" />
              </div>
            </section>

            {/* Chapter 8: Questions Broadsheet (#faq) */}
            <section id="faq" className={p.faqChapter} aria-labelledby="faq-title">
              <div className={p.chapterInner}>
                <StaffHeading id="faq-title">Questions</StaffHeading>
                <div className={p.faqList}>
                  {FAQ.map((f) => (
                    <details key={f.id} id={f.id} className={p.faqItem}>
                      <summary className={p.faqSummary}>
                        <span className={p.faqQ}>{f.q}</span>
                        <span className={p.faqToggle} aria-hidden="true" />
                      </summary>
                      <div className={p.faqAnswer}>
                        <p>{f.a}</p>
                        {f.links?.length ? (
                          <p className={p.faqLinks}>
                            {f.links.map((l) => (
                              <a key={l.href} href={l.href}>
                                {l.label}
                              </a>
                            ))}
                          </p>
                        ) : null}
                      </div>
                    </details>
                  ))}
                </div>
              </div>
              {/* biome-ignore lint/security/noDangerouslySetInnerHtml: static FAQ JSON-LD with < escaped */}
              <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqJsonLd }} />
            </section>
          </main>

          {/* Playbill Footer Band + Special Arrangement Colophon */}
          <footer>
            <div className={p.footerBand}>
              <div className={`${p.chapterInner} ${p.footerRow}`}>
                <div>
                  <p className={p.wordmark}>
                    <span className={p.stampSeal}>
                      <BagGlyph size={18} />
                    </span>
                    <span className={p.wordmarkText}>Spend the Bag</span>
                  </p>
                  <p className={p.footerMeta}>A HFSP Labs project</p>
                </div>
                <nav aria-label="Footer" className={p.footerLinks}>
                  <a href="#app">Check your bag</a>
                  <a href="/points">DUST points</a>
                  <a href={REPO_URL} rel="noopener noreferrer">
                    Source code
                  </a>
                  <a href="mailto:info@hfsp.xyz">info@hfsp.xyz</a>
                </nav>
              </div>
            </div>
            <div className={p.colophon}>
              <p>
                <a href="https://www.coingecko.com/en/api" rel="noopener noreferrer">
                  Data provided by CoinGecko
                </a>
                {" · "}
                <a href="https://www.geckoterminal.com" rel="noopener noreferrer">
                  On-chain data provided by GeckoTerminal
                </a>
              </p>
              <p>Built for the CoinGecko x Superteam Long Tail hackathon.</p>
            </div>
          </footer>
        </div>

        <PlaybillGivePopup />
      </div>
    </Providers>
  );
}
