import { CHARITIES, MAX_GIVE_USDC, MIN_GIVE_USDC } from "../../lib/charities";
import { MAX_FEE_BPS } from "../../lib/fees";
import { MAX_ORDER_USDC } from "../../lib/limits";

/** Single source for the FAQ HTML and the FAQPage JSON-LD. Plain text answers only. */

export interface FaqItem {
  id: string;
  q: string;
  a: string;
  links?: { href: string; label: string }[];
}

const feePct = `${(MAX_FEE_BPS / 100).toString()}%`;
const charityNames = CHARITIES.map((c) => `${c.name} (campaign "${c.campaign}")`)
  .join(", ")
  .replace(/, ([^,]*)$/, " and $1");

export const FAQ: FaqItem[] = [
  {
    id: "what-it-does",
    q: "What does Spend the Bag do?",
    a: "It turns leftover tokens in a Solana wallet into gift cards, phone top-ups and eSIMs, or into a donation. Each token is valued in your own currency and labelled by what you can really do with it. The app proposes which tokens to sell, and you approve the swaps and the payment in your own wallet.",
  },
  {
    id: "connect-wallet",
    q: "What does connecting my wallet allow?",
    a: "Connecting only shares your public address, so the app can read your balances. Nothing is signed or sent until you approve a transaction in your own wallet, and the address is not put in the page URL. To look around first, try the sample wallet.",
  },
  {
    id: "dust-sweep",
    q: 'What does "Give all my dust" do?',
    a: "It finds the small leftover tokens in your wallet (sellable ones worth up to 25 USD each, never SOL or stablecoins), plans selling them for USDC with live Jupiter quotes, and sends what they fetch to the charity you picked. You see every token it will sell before you approve, and your own USDC is left alone.",
  },
  {
    id: "how-value",
    q: "How is the value worked out?",
    a: "Balances, prices and pool reserves come from CoinGecko onchain data, and Jupiter quotes show what a sale would return. The value shown is after slippage, so it is what you could get and not the price on a chart. Every figure links to the call and time it came from. A missing price is shown as missing and never as zero.",
  },
  {
    id: "labels",
    q: 'What do "Can spend", "Hard to sell", "Too small to spend" and "No market found" mean?',
    a: "Can spend means the token has a price and a market deep enough to sell into. Hard to sell means it has a price but the market is thin, so a sale would lose a lot to slippage. Too small to spend means it is worth too little to bother. No market found means no pool or price was found for it.",
  },
  {
    id: "what-can-i-buy",
    q: "What can I buy?",
    a: "Gift cards and eSIMs from Cryptorefills. When the live catalog is off, the app shows a demo list of face values and payment stays off. The app says which of the two you are looking at.",
  },
  {
    id: "approvals",
    q: "How many approvals will my wallet ask for?",
    a: "One or two. If your wallet does not hold enough USDC, the first approval is a Jupiter swap that turns the chosen tokens into USDC. The second is the USDC payment to Cryptorefills. A wallet that already holds enough USDC approves once, and a service fee, if one is set, is signed in the same approval.",
  },
  {
    id: "sol-fees",
    q: "Do I need SOL for fees?",
    a: "A little. Every transaction is sent from your wallet, which pays a fraction of a cent in SOL for each: the swaps, the card payment, a donation and the small fee receipt. If the card provider's payment address has no USDC account yet, the payment also opens one for about 0.002 SOL, and the app says so before you sign.",
  },
  {
    id: "cost",
    q: "What does it cost?",
    a: `The service fee is up to ${feePct} and it is always shown as its own line before you sign. It rounds down. For a donation it is added on top, so the charity receives the full amount you chose. If no fee wallet is set, there is no fee.`,
  },
  {
    id: "safe",
    q: "Is it safe? Can the app take my tokens?",
    a: `No. The app never holds a private key, never asks for a seed phrase and cannot move anything you did not approve in your wallet. You see what each transaction does before your wallet opens, and orders are capped at ${MAX_ORDER_USDC} USDC.`,
  },
  {
    id: "give",
    q: "How does Give work and who receives it?",
    a: `You pick an amount from ${MIN_GIVE_USDC} to ${MAX_GIVE_USDC} USDC. Only charities on a fixed list in the code can receive, each with public sources that publish its wallet, and no address typed in or passed in a link can become a recipient. Today the list has ${charityNames}. The transaction carries a Solana memo with the charity and the amount, and the receipt links to it.`,
    links: CHARITIES.map((c) => ({ href: c.url, label: `${c.name} campaign page` })),
  },
  {
    id: "dust-points",
    q: "What are DUST points?",
    a: "Points for using Spend the Bag. There is no token and no promised value. You earn one point per US cent of a gift card bought or a donation sent, counted from the USDC that moved on chain and not from what the browser reports.",
    links: [{ href: "/points", label: "See your points" }],
  },
  {
    id: "claude",
    q: "Can I use it from Claude or another AI assistant?",
    a: "Yes. An MCP server lets Claude Code, Claude Desktop and other MCP clients check a wallet and plan a purchase or a donation. It only prepares, so you review the plan and sign in your own wallet. It runs on your machine from a clone of the repo.",
    links: [{ href: "#claude", label: "Setup steps" }],
  },
];
