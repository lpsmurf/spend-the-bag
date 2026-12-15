import "server-only";
import { CallLog } from "@long-tail/core";

/**
 * Cryptorefills public MCP server (JSON-RPC 2.0 over HTTP, stateless, no key). Every call runs on
 * our server; the browser only signs the USDC payment. Each tool call is recorded in the call log
 * under source `cryptorefills` with endpoint `mcp:<tool>`. Order bodies hold an email and orders a
 * token, so params only ever record the country and brand.
 */

export const CRYPTOREFILLS_MCP_ORIGIN = "https://api.cryptorefills.com";
const MCP_PATH = "/mcp/http";
/** The server refuses requests without this exact agent string. */
const USER_AGENT = "Cryptorefills-MCP/1.0";

/** One brand as `listBrands` lists it. */
export interface McpBrand {
  brand: string;
  family?: string;
  kind?: string;
  category?: string;
  is_out_of_stock?: boolean;
}

/** One product of a brand (`listProductsForCountry`). */
export interface McpProduct {
  product_id: string;
  is_dynamic?: boolean;
  denomination?: string | null;
  coin_amount?: string | null;
  coin?: string;
  range?: { min?: number; max?: number; currency?: string; step_size?: number } | null;
  face_value?: {
    currency_code?: string;
    amount?: { type?: string; price?: string; min?: string; max?: string };
  };
}

export interface McpBrandProducts {
  brand: string;
  family?: string;
  kind?: string;
  category?: string;
  is_out_of_stock?: boolean;
  products?: McpProduct[];
}

/** Body of `validateOrder` and `createOrder`. */
export interface McpOrderBody {
  payment: { type: "via"; payment_via: "USER_WALLET"; coin: "USDC"; network: "Solana" };
  deliveries: {
    denomination: string;
    brand_name: string;
    beneficiary_account: string;
    country_code: string;
    product_value?: string;
  }[];
  user?: { email: string };
  lang?: string;
  refund_wallet_address?: string;
}

export interface McpValidation {
  coin?: string;
  coin_amount?: string;
  problems?: unknown[];
}

/** The parts of a created order the payment needs. */
export interface CreatedOrder {
  orderId: string;
  /** Returned only by `createOrder`; needed for every status lookup. Never logged. */
  orderToken: string;
  /** Where the USDC goes: a Solana owner address or a USDC token account. */
  walletAddress: string;
  /** Exact USDC to send, as the provider's decimal string. */
  coinAmount: string;
  /** Payment deadline (ms since epoch) when the provider gives one. */
  expiresAt?: number;
}

export interface OrderStatus {
  order_id: string;
  status: "processing" | "completed" | "failed" | "expired";
  deliveries: {
    delivery_state?: string;
    brand_name?: string;
    product_name?: string;
    voucher_code?: string;
    pin?: string;
    url?: string;
  }[];
}

export class CryptorefillsError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CryptorefillsError";
  }
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** The JSON-RPC message in a response body: plain JSON, or the last `data:` line of an SSE stream. */
export function parseRpcBody(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const data = trimmed
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((l) => l.length > 0);
  const last = data.at(-1);
  if (!last) throw new Error("empty");
  return JSON.parse(last);
}

/**
 * The tool's payload: `result.structuredContent.result`, or the second text block parsed. Throws
 * on a JSON-RPC error, an `isError` result, or the server's `{ status: "error" }` payload.
 */
export function toolPayload(message: unknown): unknown {
  const m = obj(message);
  const err = obj(m?.error);
  if (err)
    throw new CryptorefillsError(`The card provider refused: ${String(err.message ?? "error")}.`);
  const result = obj(m?.result);
  if (!result) throw new CryptorefillsError("The card provider sent an unreadable answer.");
  const content = Array.isArray(result.content) ? result.content : [];
  if (result.isError === true) {
    const t = content.map((c) => obj(c)?.text).find((x) => typeof x === "string");
    throw new CryptorefillsError(
      `The card provider refused: ${String(t ?? "error").slice(0, 200)}`,
    );
  }
  let payload: unknown;
  const structured = obj(result.structuredContent);
  if (structured && "result" in structured) payload = structured.result;
  else {
    const text = obj(content[1])?.text;
    try {
      payload = typeof text === "string" ? obj(JSON.parse(text))?.result : undefined;
    } catch {
      payload = undefined;
    }
  }
  if (payload === undefined)
    throw new CryptorefillsError("The card provider sent an unreadable answer.");
  const p = obj(payload);
  if (p?.status === "error")
    throw new CryptorefillsError(
      `The card provider refused: ${String(p.error ?? "error").slice(0, 200)}`,
    );
  return payload;
}

export class CryptorefillsMcpClient {
  readonly log: CallLog;
  readonly origin: string;
  private readonly f: typeof fetch;
  private readonly now: () => Date;
  private nextId = 1;

  constructor(
    opts: { origin?: string; fetch?: typeof fetch; log?: CallLog; now?: () => Date } = {},
  ) {
    this.origin = opts.origin ?? CRYPTOREFILLS_MCP_ORIGIN;
    this.f = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.log = opts.log ?? new CallLog();
    this.now = opts.now ?? (() => new Date());
  }

  /** One `tools/call`. `params` are what the call log records: never an email or a token. */
  private async call(
    tool: string,
    args: Record<string, unknown>,
    params: Record<string, string> = {},
  ): Promise<{ payload: unknown; callId: string; at: string }> {
    const endpoint = `mcp:${tool}`;
    const requestedAt = this.now().toISOString();
    const started = Date.now();
    let res: Response;
    let text: string;
    try {
      res = await this.f(`${this.origin}${MCP_PATH}`, {
        method: "POST",
        headers: {
          "user-agent": USER_AGENT,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this.nextId++,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
        cache: "no-store",
      });
      text = await res.text();
    } catch (err) {
      this.log.add({
        source: "cryptorefills",
        endpoint,
        params,
        requestedAt,
        respondedAt: this.now().toISOString(),
        durationMs: Date.now() - started,
        cacheHit: false,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new CryptorefillsError("Could not reach the card provider.");
    }
    const at = this.now().toISOString();
    const entry = this.log.add({
      source: "cryptorefills",
      endpoint,
      params,
      requestedAt,
      respondedAt: at,
      status: res.status,
      durationMs: Date.now() - started,
      cacheHit: false,
    });
    if (!res.ok)
      throw new CryptorefillsError(`The card provider returned HTTP ${res.status}.`, res.status);
    let message: unknown;
    try {
      message = parseRpcBody(text);
    } catch {
      throw new CryptorefillsError("The card provider sent an unreadable answer.");
    }
    return { payload: toolPayload(message), callId: entry.id, at };
  }

  async brands(country: string): Promise<McpBrand[]> {
    const cc = country.toUpperCase();
    const { payload } = await this.call("listBrands", { country_code: cc }, { country_code: cc });
    const cats = obj(payload)?.categories;
    if (!Array.isArray(cats)) throw new CryptorefillsError("The brand list was unreadable.");
    const out: McpBrand[] = [];
    const seen = new Set<string>();
    for (const c of cats) {
      const cat = obj(c);
      if (!cat || !Array.isArray(cat.brands)) continue;
      for (const b of cat.brands) {
        const brand = obj(b);
        if (!brand || typeof brand.brand !== "string" || seen.has(brand.brand)) continue;
        seen.add(brand.brand);
        out.push({
          brand: brand.brand,
          ...(typeof brand.family === "string" ? { family: brand.family } : {}),
          kind: String(brand.kind ?? cat.kind ?? ""),
          category: String(brand.category ?? cat.category ?? ""),
          is_out_of_stock: brand.is_out_of_stock === true,
        });
      }
    }
    return out;
  }

  async products(
    country: string,
    brand: string,
  ): Promise<{ brands: McpBrandProducts[]; callId: string; at: string }> {
    const cc = country.toUpperCase();
    const { payload, callId, at } = await this.call(
      "listProductsForCountry",
      { country_code: cc, brand_name: brand, coin: "USDC" },
      { country_code: cc, brand_name: brand },
    );
    if (!Array.isArray(payload)) throw new CryptorefillsError("The product list was unreadable.");
    return { brands: payload as McpBrandProducts[], callId, at };
  }

  /** USDC price of one face value of a range product. */
  async price(
    country: string,
    brand: string,
    faceValue: number,
  ): Promise<{ coinAmount: string; productId?: string; callId: string; at: string }> {
    const cc = country.toUpperCase();
    const { payload, callId, at } = await this.call(
      "getProductPrice",
      { brand_name: brand, country_code: cc, face_value: faceValue, coin: "USDC" },
      { country_code: cc, brand_name: brand, face_value: String(faceValue) },
    );
    const p = obj(payload);
    if (typeof p?.coin_amount !== "string" || (p.coin !== undefined && p.coin !== "USDC"))
      throw new CryptorefillsError("The card provider gave no USDC price.");
    return {
      coinAmount: p.coin_amount,
      ...(typeof p.product_id === "string" ? { productId: p.product_id } : {}),
      callId,
      at,
    };
  }

  /** Checks an order without creating it. No side effects. */
  async validate(
    body: McpOrderBody,
  ): Promise<{ result: McpValidation; callId: string; at: string }> {
    const { payload, callId, at } = await this.call("validateOrder", { body }, bodyParams(body));
    const p = obj(payload);
    if (!p) throw new CryptorefillsError("The order check was unreadable.");
    return { result: p as McpValidation, callId, at };
  }

  /** Creates a real order that waits for payment. */
  async create(body: McpOrderBody): Promise<{ order: CreatedOrder; callId: string; at: string }> {
    const { payload, callId, at } = await this.call("createOrder", { body }, bodyParams(body));
    return { order: parseCreated(payload), callId, at };
  }

  async status(orderId: string, orderToken: string): Promise<OrderStatus> {
    return (await this.statusDetail(orderId, orderToken)).status;
  }

  /**
   * `status`, plus the raw payment fields the DUST ledger checks (each only when the provider sends
   * it) and the call that read them. The token is sent, never logged.
   */
  async statusDetail(
    orderId: string,
    orderToken: string,
  ): Promise<{ status: OrderStatus; payment: OrderPayment; callId: string; at: string }> {
    const { payload, callId, at } = await this.call("getOrderStatus", {
      order_id: orderId,
      order_token: orderToken,
    });
    return {
      status: normaliseStatus(payload, orderId),
      payment: orderPayment(payload),
      callId,
      at,
    };
  }
}

/** Raw payment fields of an order status, as the provider names them. */
export interface OrderPayment {
  order_state?: string;
  payment_state?: string;
  coin?: string;
  network?: string;
  coin_amount?: string;
  wallet_address?: string;
}

export function orderPayment(payload: unknown): OrderPayment {
  const pick = pickers(payload);
  const out: OrderPayment = {};
  for (const k of [
    "order_state",
    "payment_state",
    "coin",
    "network",
    "coin_amount",
    "wallet_address",
  ] as const) {
    const v = pick(k);
    if (typeof v === "string") out[k] = v;
    else if (k === "coin_amount" && typeof v === "number") out[k] = String(v);
  }
  return out;
}

/** Country and brand of the order's delivery: all the call log keeps of an order body. */
function bodyParams(body: McpOrderBody): Record<string, string> {
  const d = body.deliveries[0];
  return d ? { country_code: d.country_code, brand_name: d.brand_name } : {};
}

/**
 * Where a field of the created order sits: at the root, under `payment`, under `order` or under
 * `order.payment` (createOrder's shape is documented, not yet observed).
 */
function pickers(payload: unknown) {
  const root = obj(payload) ?? {};
  const order = obj(root.order) ?? {};
  const layers = [root, obj(root.payment) ?? {}, order, obj(order.payment) ?? {}];
  return (k: string): unknown => layers.map((l) => l[k]).find((v) => v !== undefined && v !== null);
}

function parseTime(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
}

export function parseCreated(payload: unknown): CreatedOrder {
  const pick = pickers(payload);
  const orderId = pick("order_id");
  const orderToken = pick("order_token");
  const walletAddress = pick("wallet_address");
  const coinAmount = pick("coin_amount");
  const coin = pick("coin");
  const network = pick("network");
  if (typeof orderId !== "string" || typeof orderToken !== "string" || !orderToken)
    throw new CryptorefillsError("The card provider created no usable order.");
  if (typeof walletAddress !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(walletAddress))
    throw new CryptorefillsError("The order has no Solana payment address. Not paying.");
  if (typeof coinAmount !== "string" && typeof coinAmount !== "number")
    throw new CryptorefillsError("The order has no USDC amount. Not paying.");
  if (coin !== undefined && coin !== "USDC")
    throw new CryptorefillsError("The order is not payable in USDC. Not paying.");
  if (typeof network === "string" && network.toLowerCase() !== "solana")
    throw new CryptorefillsError("The order is not payable on Solana. Not paying.");
  const expiresAt = ["expires_at", "expiration_date", "expiry", "payment_expires_at", "expire_at"]
    .map((k) => parseTime(pick(k)))
    .find((t) => t !== undefined);
  return {
    orderId,
    orderToken,
    walletAddress,
    coinAmount: String(coinAmount),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

/** A decimal USDC string as base units; null if it isn't one (or has more than 6 decimals). */
export function usdcUnits(v: unknown): bigint | null {
  const s = typeof v === "number" ? String(v) : v;
  if (typeof s !== "string") return null;
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(s.trim());
  if (!m?.[1]) return null;
  const frac = (m[2] ?? "").replace(/0+$/, "");
  if (frac.length > 6) return null;
  return BigInt(m[1]) * 1_000_000n + BigInt(frac.padEnd(6, "0") || "0");
}

const STATES: Record<string, OrderStatus["status"]> = {
  Done: "completed",
  Expired: "expired",
  Canceled: "failed",
  Cancelled: "failed",
  WaitingForPayment: "processing",
  WaitingForManualAction: "processing",
};

export function normaliseStatus(payload: unknown, orderId: string): OrderStatus {
  const pick = pickers(payload);
  const state = pick("order_state");
  const payState = pick("payment_state");
  const status =
    typeof state === "string" && STATES[state]
      ? STATES[state]
      : payState === "Expired"
        ? "expired"
        : "processing";
  const raw = pick("deliveries");
  const deliveries: OrderStatus["deliveries"] = [];
  for (const d of Array.isArray(raw) ? raw : []) {
    const del = obj(d);
    if (!del) continue;
    const dv = obj(del.deliverable) ?? del;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const code = str(dv.pin_code);
    const isUrl = code !== undefined && /^https?:\/\//i.test(code);
    const pin = str(dv.security_code);
    const brand = str(dv.brand_name);
    const denomination = str(dv.denomination);
    const deliveryState = str(del.delivery_state) ?? str(dv.delivery_state);
    deliveries.push({
      ...(deliveryState ? { delivery_state: deliveryState } : {}),
      ...(brand ? { brand_name: brand } : {}),
      ...(brand && denomination ? { product_name: `${brand} ${denomination}` } : {}),
      ...(code && !isUrl ? { voucher_code: code } : {}),
      ...(code && isUrl ? { url: code } : {}),
      ...(pin ? { pin } : {}),
    });
  }
  const id = pick("order_id");
  return { order_id: typeof id === "string" ? id : orderId, status, deliveries };
}
