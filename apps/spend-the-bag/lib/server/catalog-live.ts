import "server-only";
import type { CallLog } from "@long-tail/core";
import {
  type CatalogProvider,
  demoCatalog,
  type Product,
  type ProductKind,
  type ProductOption,
} from "../catalog";
import { CryptorefillsMcpClient, type McpBrandProducts } from "./cryptorefills-mcp";

/** Brands tried first when a country has many; matched against the brand and family names. */
const PREFERRED =
  /amazon|steam|spotify|netflix|uber|airbnb|google play|apple|playstation|xbox|esim|airalo/i;
const MAX_BRANDS = 6;
const RANGE_PRESETS = [5, 10, 25, 50, 100];
const LIST_TTL_MS = 15 * 60_000;

/**
 * Which provider kinds we sell. Gift cards and eSIMs are delivered by email; phone top-ups need a
 * phone number as the beneficiary, which this flow does not ask for, so they are left out.
 */
function kindOf(kind?: string, category?: string): ProductKind | undefined {
  if (kind === "giftcard") return "gift_card";
  if (kind === "mobile_recharge" && category === "e-sim") return "esim";
  return undefined;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Turns one `listProductsForCountry` answer into products with selectable face values. A fixed
 * product gives one option with its USDC price (sourced to that call); a range product gives a few
 * preset values within its min and max, priced at plan time (`getProductPrice`).
 */
export function groupCatalog(
  country: string,
  brands: McpBrandProducts[],
  ref?: { callId: string; at: string },
): Product[] {
  const byKey = new Map<string, Product>();
  for (const b of brands) {
    const kind = kindOf(b.kind, b.category);
    if (!kind || b.is_out_of_stock || typeof b.brand !== "string") continue;
    for (const it of b.products ?? []) {
      if (typeof it?.product_id !== "string") continue;
      const currency = it.face_value?.currency_code ?? it.range?.currency;
      if (!currency || !/^[A-Z]{3}$/.test(currency)) continue;
      const key = `cr:${country}:${b.brand}:${currency}`;
      let p = byKey.get(key);
      if (!p) {
        p = { id: key, kind, brand: b.brand, countries: [country], currency, options: [] };
        byKey.set(key, p);
      }
      const amount = it.face_value?.amount;
      if (!it.is_dynamic && amount?.type !== "range") {
        const value = num(amount?.price);
        if (value === undefined || value <= 0 || typeof it.denomination !== "string") continue;
        const o: ProductOption = {
          value,
          providerId: it.product_id,
          denomination: it.denomination,
        };
        const price = num(it.coin_amount);
        if (price !== undefined && price > 0 && (it.coin ?? "USDC") === "USDC") {
          o.priceUsdc = price;
          if (ref)
            o.priceRef = {
              callId: ref.callId,
              source: "cryptorefills",
              endpoint: "mcp:listProductsForCountry",
              asOf: ref.at,
            };
        }
        p.options.push(o);
      } else {
        const min = num(amount?.min) ?? num(it.range?.min);
        const max = num(amount?.max) ?? num(it.range?.max);
        if (min === undefined || max === undefined || min <= 0 || min > max) continue;
        const values = [
          ...new Set([min, ...RANGE_PRESETS.filter((v) => v > min && v <= max)]),
        ].slice(0, 4);
        for (const value of values)
          if (!p.options.some((o) => o.value === value))
            p.options.push({ value, providerId: it.product_id, sendValue: true });
      }
    }
  }
  const out = [...byKey.values()].filter((p) => p.options.length > 0);
  for (const p of out) p.options.sort((a, b) => a.value - b.value);
  return out;
}

export function parseProductId(
  id: string,
): { country: string; brand: string; currency: string } | null {
  const m = /^cr:([A-Z]{2}):(.+):([A-Z]{3})$/.exec(id);
  return m?.[1] && m[2] && m[3] ? { country: m[1], brand: m[2], currency: m[3] } : null;
}

const listCache = new Map<string, { at: number; products: Product[] }>();

export function liveCatalog(opts: { fetch?: typeof fetch } = {}): CatalogProvider {
  const client = (log?: CallLog) =>
    new CryptorefillsMcpClient({ ...opts, ...(log ? { log } : {}) });
  return {
    id: "cryptorefills",
    live: true,
    async list(country) {
      const cc = country.toUpperCase();
      const hit = listCache.get(cc);
      if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.products;
      const c = client();
      const brands = (await c.brands(cc)).filter(
        (b) => !b.is_out_of_stock && kindOf(b.kind, b.category),
      );
      const preferred = brands.filter((b) => PREFERRED.test(`${b.brand} ${b.family ?? ""}`));
      const pick = (preferred.length > 0 ? preferred : brands).slice(0, MAX_BRANDS);
      const products: Product[] = [];
      for (const b of pick) {
        try {
          const { brands: rows } = await c.products(cc, b.brand);
          products.push(...groupCatalog(cc, rows));
        } catch {
          // One brand failing shouldn't hide the others.
        }
      }
      listCache.set(cc, { at: Date.now(), products });
      return products;
    },
    async get(country, productId, log?: CallLog) {
      const parsed = parseProductId(productId);
      if (!parsed || parsed.country !== country.toUpperCase()) return undefined;
      const { brands, callId, at } = await client(log).products(parsed.country, parsed.brand);
      return groupCatalog(parsed.country, brands, { callId, at }).find((p) => p.id === productId);
    },
    async price(country, productId, value, log?: CallLog) {
      const parsed = parseProductId(productId);
      if (!parsed || parsed.country !== country.toUpperCase()) return undefined;
      const r = await client(log).price(parsed.country, parsed.brand, value);
      const priceUsdc = num(r.coinAmount);
      if (priceUsdc === undefined || priceUsdc <= 0) return undefined;
      return {
        priceUsdc,
        priceRef: {
          callId: r.callId,
          source: "cryptorefills",
          endpoint: "mcp:getProductPrice",
          asOf: r.at,
        },
      };
    },
  };
}

/**
 * Live Cryptorefills catalog when `CRYPTOREFILLS_CATALOG=live`, otherwise the demo. A product id
 * from the demo (shown while Cryptorefills is unreachable) is always served by the demo, so it can
 * be planned but never paid: the demo is not `live`.
 */
export function catalogFromEnv(
  env: Record<string, string | undefined> = process.env,
  opts: { fetch?: typeof fetch } = {},
  productId?: string,
): CatalogProvider {
  if (env.CRYPTOREFILLS_CATALOG !== "live") return demoCatalog;
  if (productId !== undefined && !parseProductId(productId)) return demoCatalog;
  return liveCatalog(opts);
}
