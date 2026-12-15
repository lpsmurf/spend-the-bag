import type { Charity } from "../../lib/charities";

/** The one campaign the app can give to. Looked up from CHARITIES by id in Causes.tsx. */
export const FEATURED_ID = "serbs-for-serbs-baric";

export const FEATURED = {
  id: FEATURED_ID,
  campaign: "For Barič",
  text: "Serbs for Serbs runs a Solana donation campaign for families affected by the Barič factory explosion, in collaboration with Superteam Balkan.",
  badge: "In the app",
  // amount is required for the app to prefill Give (lib/deeplink.ts); it stays editable there.
  giveHref: `/?intent=give&charity=${FEATURED_ID}&amount=10#app`,
  collabUrl: "https://x.com/burnitfame_/status/2131807461338206403",
  image: "/causes/serbs-for-serbs-baric.png",
} as const;

export interface OtherCause {
  name: string;
  url: string;
  /** The campaign the app gives to, when the app supports this organisation. */
  campaign?: string;
  /** Deep link into the app's Give flow; set means the slide offers "Give in the app". */
  giveHref?: string;
  /** What the app sends for in-app causes: USDC directly, or SOL after a swap. */
  asset?: "USDC" | "SOL";
  /** Image for the slide cover, served from /public/causes. */
  image?: string;
  /** "contain" for logo images that must not be cropped; default is "cover". */
  imageFit?: "contain";
}

/** Campaigns built into the app besides the featured one (SOL-only charities). */
export const IN_APP: readonly OtherCause[] = [
  {
    name: "World Aid Network",
    campaign: "Emergency Disaster Fund",
    url: "https://worldaidnetwork.org/donate-solana",
    giveHref: "/?intent=give&charity=world-aid-network&amount=10#app",
    asset: "SOL",
    image: "/causes/world-aid-network.jpg",
  },
  {
    name: "Rainforest Foundation US",
    campaign: "Crypto donations",
    url: "https://rainforestfoundation.org/give/cryptocurrency/",
    giveHref: "/?intent=give&charity=rainforest-foundation&amount=10#app",
    asset: "SOL",
    image: "/causes/rainforest-foundation.jpg",
  },
  {
    name: "Electronic Frontier Foundation",
    campaign: "Crypto donations",
    url: "https://www.eff.org/pages/other-ways-give-and-donor-support",
    giveHref: "/?intent=give&charity=eff&amount=10#app",
    asset: "SOL",
    image: "/causes/eff.png",
  },
  {
    name: "Nepal Relief",
    campaign: "Nepal disaster relief fund",
    url: "https://nepalrelief.org/",
    giveHref: "/?intent=give&charity=nepal-relief&amount=10#app",
    asset: "USDC",
    image: "/causes/nepal-relief.png",
  },
  {
    name: "Marine Reef Habitats",
    campaign: "Coral reef restoration",
    url: "https://marinereefhabitats.org/crypto-donations",
    giveHref: "/?intent=give&charity=marine-reef-habitats&amount=10#app",
    asset: "USDC",
    image: "/causes/marine-reef-habitats.png",
  },
  {
    name: "Marine Megafauna Foundation",
    campaign: "Marine conservation",
    url: "https://marinemegafauna.org/donate-with-crypto",
    giveHref: "/?intent=give&charity=marine-megafauna&amount=10#app",
    asset: "SOL",
    image: "/causes/marine-megafauna.jpg",
  },
];

export const OTHERS_BADGE = "Coming soon";
export const OTHERS_CHECKED = "13 Dec 2026";
export const OTHERS_NOTE = "In-app giving for this cause is coming soon.";

/** Organisations whose own donation page lists SOL but which the app cannot give to yet. Checked 2026-12-13. */
export const OTHERS: readonly OtherCause[] = [
  {
    name: "American Cancer Society",
    url: "https://www.cancer.org/donate/donate-crypto.html",
    image: "/causes/american-cancer-society.png",
    imageFit: "contain",
  },
  {
    name: "Go Conscious Earth",
    url: "https://www.gcearth.org/give-crypto",
    image: "/causes/go-conscientious-earth.jpg",
    imageFit: "contain",
  },
  {
    name: "Lifting Hands International",
    url: "https://www.lhi.org/donate-crypto",
    image: "/causes/lifting-hands.jpg",
    imageFit: "contain",
  },
  {
    name: "Pediatric Cancer Research Foundation",
    url: "https://www.pcrf-kids.org/contribute-cure/cryptocurrency/",
    image: "/causes/pcrf-kids.webp",
    imageFit: "contain",
  },
  {
    name: "Save the Children Federation, Inc.",
    url: "https://www.savethechildren.org/us/ways-to-help/ways-to-give/ways-to-help/cryptocurrency-donation",
    image: "/causes/save-the-children.png",
    imageFit: "contain",
  },
  {
    name: "SOS Children's Villages USA",
    url: "https://www.sos-usa.org/crypto-donation",
    image: "/causes/sos-childrens-villages.jpg",
  },
  {
    name: "Surge for Water",
    url: "https://surgeforwater.org/donate-crypto/",
    image: "/causes/surge-for-water.webp",
  },
];

/** What the client wrapper needs for the featured slide, taken from the charity record. */
export interface FeaturedView {
  name: string;
  campaign: string;
  text: string;
  badge: string;
  giveHref: string;
  campaignUrl: string;
  collabUrl: string;
  walletShort: string;
  sourceUrls: readonly string[];
  image?: string;
}

export function featuredView(charity: Charity): FeaturedView {
  return {
    name: charity.name,
    campaign: FEATURED.campaign,
    text: FEATURED.text,
    badge: FEATURED.badge,
    giveHref: FEATURED.giveHref,
    campaignUrl: charity.url,
    collabUrl: FEATURED.collabUrl,
    walletShort: `${charity.wallet.slice(0, 4)}...${charity.wallet.slice(-4)}`,
    sourceUrls: charity.sourceUrls,
    image: FEATURED.image,
  };
}
