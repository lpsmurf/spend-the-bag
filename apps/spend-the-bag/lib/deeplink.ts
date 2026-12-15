/**
 * Links into the app that carry a prepared choice (what to buy or give, how much, which currency),
 * so an agent can hand the user a plan and the user signs it in the browser. The link carries no
 * wallet and no recipient address: the user connects their own wallet, and a charity is only ever
 * picked by registry id (lib/charities.ts). Opening the link fills the form; nothing is sent
 * until the user plans and signs.
 *
 * Pure and dependency-free: the page reads it on the server and the MCP server builds with it.
 */
import { CHARITIES, MAX_GIVE_USDC, MIN_GIVE_USDC } from "./charities";
import { CURRENCIES } from "./currency";

// Same fallback as app/landing/links.ts SITE_URL; kept local so this module stays dependency-free
// for the MCP server. NEXT_PUBLIC_ vars are inlined at build time.
export const APP_URL = (
  process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://spend-the-bag.vercel.app"
).replace(/\/+$/, "");

export type Prefill =
  | { intent: "give"; currency?: string; charityId: string; amountUsdc: number }
  | {
      intent: "buy";
      currency?: string;
      country: string;
      productId: string;
      denomination: number;
    };

const currencyOk = (c: string | null): string | undefined => {
  const u = c?.toUpperCase();
  return u && (CURRENCIES as readonly string[]).includes(u) ? u : undefined;
};

/** The link for `p` on `base` (defaults to the deployed app). The app lives on the landing page. */
export function buildDeepLink(p: Prefill, base: string = APP_URL): string {
  const q = new URLSearchParams({ intent: p.intent });
  const cur = currencyOk(p.currency ?? null);
  if (cur) q.set("currency", cur);
  if (p.intent === "give") {
    q.set("charity", p.charityId);
    q.set("amount", String(p.amountUsdc));
  } else {
    q.set("country", p.country);
    q.set("product", p.productId);
    q.set("denomination", String(p.denomination));
  }
  return `${base.replace(/\/+$/, "")}/?${q}`;
}

type Params = { get(name: string): string | null };

/** What a link asks for, or null when it is absent or invalid. Anything unknown is dropped. */
export function parseDeepLink(params: Params): Prefill | null {
  const currency = currencyOk(params.get("currency"));
  const base = currency ? { currency } : {};
  const intent = params.get("intent");
  if (intent === "give") {
    const charityId = params.get("charity") ?? "";
    const amountUsdc = Number(params.get("amount"));
    if (
      !CHARITIES.some((c) => c.id === charityId) ||
      !Number.isFinite(amountUsdc) ||
      amountUsdc < MIN_GIVE_USDC ||
      amountUsdc > MAX_GIVE_USDC
    )
      return null;
    return { intent, ...base, charityId, amountUsdc };
  }
  if (intent === "buy") {
    const country = (params.get("country") ?? "").toUpperCase();
    const productId = params.get("product") ?? "";
    const denomination = Number(params.get("denomination"));
    if (
      !/^[A-Z]{2}$/.test(country) ||
      productId.length === 0 ||
      productId.length > 120 ||
      !Number.isFinite(denomination) ||
      denomination <= 0
    )
      return null;
    return { intent, ...base, country, productId, denomination };
  }
  return null;
}
