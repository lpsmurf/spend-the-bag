/**
 * Where "Give" can send money: a fixed list, reviewed in code. The app only ever sends to an entry
 * here, looked up by `id`; no address typed by a user or passed in a URL can become a recipient.
 * Adding an entry needs a public source that ties the wallet to the charity (`sourceUrls`).
 *
 * No imports, so scripts/dust-airdrop.ts can load it under plain Node.
 */

export interface Charity {
  /** Stable id, written into the on-chain memo. Lowercase letters, digits and dashes. */
  id: string;
  name: string;
  /** The campaign the money goes to, as the charity names it. */
  campaign: string;
  /** Solana wallet (owner) that receives the donation, in one of `accepts`. */
  wallet: string;
  accepts: readonly ("SOL" | "USDC" | "USDT")[];
  /** The charity's own page for this campaign. */
  url: string;
  /** Public sources that publish `wallet` as the charity's address. */
  sourceUrls: readonly string[];
  /** Who checked the sources against `wallet`, and when. */
  verifiedBy: string;
}

export const CHARITIES: readonly Charity[] = [
  {
    id: "serbs-for-serbs-baric",
    name: "Serbs for Serbs (Srbi za Srbe)",
    campaign: "For Barič",
    wallet: "B2PmnxdL6n3aMBdBEKq23j8m2oSGeWSuw6q2Zp2Bj4ZL",
    accepts: ["SOL", "USDC", "USDT"],
    url: "https://serbsforserbs.org/for-baric-serbs-for-serbs-launches-fundraising-campaign-to-help-families-affected-by-tragedy/",
    sourceUrls: [
      "https://serbsforserbs.org/for-baric-serbs-for-serbs-launches-fundraising-campaign-to-help-families-affected-by-tragedy/",
      "https://x.com/SrbiZaSrbe/status/2131734659310489864",
    ],
    verifiedBy: "Project owner, from the two sources above, 2026-12-14",
  },
  {
    id: "eff",
    name: "Electronic Frontier Foundation",
    campaign: "Cryptocurrency donations",
    wallet: "7q6i7ohv1hkXTMk4maUSFkyBFTNivyQtvBxCEQnPR821",
    accepts: ["SOL"],
    url: "https://www.eff.org/pages/other-ways-give-and-donor-support",
    sourceUrls: ["https://www.eff.org/pages/other-ways-give-and-donor-support"],
    verifiedBy: "Addresses published on the charity's own donate page, checked 2026-12-15",
  },
  {
    id: "nepal-relief",
    name: "Nepal Relief",
    campaign: "Nepal disaster relief fund",
    wallet: "6ictUVu1yN3Ctd2KpwtuGUxEPhNBwUiC2n4H7XaBfe6s",
    accepts: ["SOL", "USDC"],
    url: "https://nepalrelief.org/",
    // Donations collect onchain at Engage Nepal's public relief wallet, then go to the
    // Government of Nepal Prime Minister Disaster Relief Fund.
    sourceUrls: ["https://nepalrelief.org/"],
    verifiedBy: "Wallet published on the campaign's own donate page, checked 2026-12-15",
  },
  {
    id: "marine-reef-habitats",
    name: "Marine Reef Habitats",
    campaign: "Coral reef restoration",
    wallet: "EtsfnpJnG5A4w1GcHXu6mqkbSGMpLS3KxuauY8H24TeU",
    accepts: ["SOL", "USDC"],
    url: "https://marinereefhabitats.org/crypto-donations",
    sourceUrls: ["https://marinereefhabitats.org/crypto-donations"],
    verifiedBy: "Addresses published on the charity's own donate page, checked 2026-12-15",
  },
  {
    id: "marine-megafauna",
    name: "Marine Megafauna Foundation",
    campaign: "Marine conservation",
    wallet: "3eZoCtZxTpd6r5H77scZadxoqu4qVh5ntp8iCMeeMAkD",
    accepts: ["SOL"],
    url: "https://marinemegafauna.org/donate-with-crypto",
    sourceUrls: ["https://marinemegafauna.org/donate-with-crypto"],
    verifiedBy: "Addresses published on the charity's own donate page, checked 2026-12-15",
  },
  {
    id: "world-aid-network",
    name: "World Aid Network",
    campaign: "Emergency Disaster Fund",
    wallet: "7C5KPQazAynHhbCMqR56dKFJqZrFJvHUxbQSGMEJcDV5",
    accepts: ["SOL"],
    url: "https://worldaidnetwork.org/donate-solana",
    sourceUrls: [
      "https://worldaidnetwork.org/donate-solana",
      "https://worldaidnetwork.org/data/crypto-wallets.json",
    ],
    verifiedBy: "Addresses published on the charity's own donate page, checked 2026-12-15",
  },
  {
    id: "rainforest-foundation",
    name: "Rainforest Foundation US",
    campaign: "Crypto donations",
    wallet: "8r2EpKVHLf1ASuDtj2up8TDwjkTbHbDY94UcT7jcEQ1s",
    accepts: ["SOL"],
    url: "https://rainforestfoundation.org/give/cryptocurrency/",
    // The page lists a second SOL address as an alternative ("or: GvMVynpxaPJe1X5wMpgWvkVfHe6T5YVsKmP7jNgwnmcV"); this entry uses the first.
    sourceUrls: ["https://rainforestfoundation.org/give/cryptocurrency/"],
    verifiedBy: "Addresses published on the charity's own donate page, checked 2026-12-15",
  },
];

export function charityById(id: string): Charity | undefined {
  return CHARITIES.find((c) => c.id === id);
}

/** Smallest and largest gift in USDC this app prepares. */
export const MIN_GIVE_USDC = 1;
export const MAX_GIVE_USDC = 50;
