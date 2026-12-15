/**
 * Product catalog behind one interface (spec 001 US2). The live provider is Cryptorefills
 * (lib/server/catalog-live.ts, per docs/DATA-CHECKS.md). The demo catalog lists real product types
 * with face values only: a face value is what the card is worth to the user, not a market price,
 * and the USDC cost shown for it is an estimate grounded in CoinGecko exchange rates, labelled as
 * such. Only live products can be paid for.
 */
import type { CallLog, CallRef } from "@long-tail/core";

export type ProductKind = "gift_card" | "top_up" | "esim";

export interface Product {
  id: string;
  kind: ProductKind;
  brand: string;
  /** ISO 3166 country codes, or ["*"] for anywhere. */
  countries: string[];
  currency: string;
  /** Face values the user can pick. */
  options: ProductOption[];
}

export interface ProductOption {
  /** Face value in the product's `currency`. */
  value: number;
  /** Provider product id to order. Absent in the demo, which can't be ordered. */
  providerId?: string;
  /** The provider needs `product_value` (a range product). */
  sendValue?: boolean;
  /** The provider's exact denomination string (e.g. "10 USD"), for fixed products. */
  denomination?: string;
  /** Merchant's indicative USDC price; the order's own amount confirms it at payment. */
  priceUsdc?: number;
  /** The catalog call that returned `priceUsdc`. */
  priceRef?: CallRef;
}

export interface CatalogProvider {
  readonly id: "cryptorefills" | "demo";
  /** True when prices come from the provider; false means USDC cost is an estimate. */
  readonly live: boolean;
  list(country: string): Promise<Product[]>;
  /** One product with fresh prices; `log` records the provider call so the price is grounded. */
  get(country: string, productId: string, log?: CallLog): Promise<Product | undefined>;
  /** The provider's USDC price for one face value of a range product, when it can give one. */
  price?(
    country: string,
    productId: string,
    value: number,
    log?: CallLog,
  ): Promise<{ priceUsdc: number; priceRef: CallRef } | undefined>;
}

const opts = (values: number[]): ProductOption[] => values.map((value) => ({ value }));

const DEMO: Product[] = [
  {
    id: "demo-amazon-eur",
    kind: "gift_card",
    brand: "Amazon",
    countries: ["DE", "FR", "ES", "IT", "NL"],
    options: opts([10, 25, 50]),
    currency: "EUR",
  },
  {
    id: "demo-spotify-eur",
    kind: "gift_card",
    brand: "Spotify",
    countries: ["DE", "FR", "ES", "IT", "NL"],
    options: opts([10, 30]),
    currency: "EUR",
  },
  {
    id: "demo-netflix-eur",
    kind: "gift_card",
    brand: "Netflix",
    countries: ["DE", "FR", "ES", "IT", "NL"],
    options: opts([15, 25]),
    currency: "EUR",
  },
  {
    id: "demo-amazon-usd",
    kind: "gift_card",
    brand: "Amazon",
    countries: ["US"],
    options: opts([10, 25, 50]),
    currency: "USD",
  },
  {
    id: "demo-mtn-ngn",
    kind: "top_up",
    brand: "MTN airtime",
    countries: ["NG"],
    options: opts([1000, 2000, 5000]),
    currency: "NGN",
  },
  {
    id: "demo-globe-php",
    kind: "top_up",
    brand: "Globe load",
    countries: ["PH"],
    options: opts([100, 300, 500]),
    currency: "PHP",
  },
  {
    id: "demo-esim-global",
    kind: "esim",
    brand: "Travel eSIM 1 GB",
    countries: ["*"],
    options: opts([5, 9]),
    currency: "USD",
  },
];

export const demoCatalog: CatalogProvider = {
  id: "demo",
  live: false,
  async list(country) {
    const c = country.toUpperCase();
    return DEMO.filter((p) => p.countries.includes("*") || p.countries.includes(c));
  },
  async get(country, productId) {
    return (await this.list(country)).find((p) => p.id === productId);
  },
};

/** What `/api/catalog` returns to the browser. */
export interface CatalogResponse {
  live: boolean;
  products: Product[];
  /** Set when the live provider did not answer and the demo is shown instead. */
  unavailable?: boolean;
}

/**
 * The catalog from an `/api/catalog` answer, or null for an error answer (e.g. a 502 `{ error }`
 * when the provider is down) or one whose shape the picker can't render.
 */
export function readCatalog(ok: boolean, body: unknown): CatalogResponse | null {
  if (!ok || !body || typeof body !== "object") return null;
  const { live, products, unavailable } = body as Partial<CatalogResponse>;
  if (typeof live !== "boolean" || !Array.isArray(products)) return null;
  const valid = products.every(
    (p) =>
      p &&
      typeof p.id === "string" &&
      typeof p.brand === "string" &&
      typeof p.currency === "string" &&
      Array.isArray(p.options) &&
      p.options.every((o) => typeof o?.value === "number"),
  );
  if (!valid) return null;
  return unavailable === true ? { live, products, unavailable } : { live, products };
}
