import { CallLog } from "../calllog";
import { type CallRef, type Figure, figure } from "../figure";
import type { UnsignedTx } from "../solana/types";

export const JUPITER_BASE_URL = "https://api.jup.ag/swap/v1";
/** Quotes older than this are refreshed before a transaction is built. */
export const QUOTE_TTL_MS = 30_000;

export interface QuoteRequest {
  inputMint: string;
  outputMint: string;
  /** Base units, as a string. ExactIn: amount in. ExactOut: amount out. */
  amount: string;
  mode: "ExactIn" | "ExactOut";
  slippageBps: number;
}

export interface Quote {
  request: QuoteRequest;
  inAmount: Figure<string>;
  outAmount: Figure<string>;
  /** ExactIn: minimum out after slippage. ExactOut: maximum in. Base units. */
  otherAmountThreshold: string;
  priceImpactPct: number;
  expiresAt: string;
  /** Jupiter quote response, passed back unchanged when building the swap. */
  raw: unknown;
}

/** A non-2xx Jupiter response; `body` is the (truncated) response text. */
export class JupiterHttpError extends Error {
  constructor(
    readonly endpoint: string,
    readonly status: number,
    readonly body = "",
  ) {
    super(`Jupiter ${endpoint} returned ${status}`);
    this.name = "JupiterHttpError";
  }

  /** True only for Jupiter's explicit "no route for this pair/amount" answer. */
  get isNoRoute(): boolean {
    if (this.status !== 400 && this.status !== 404) return false;
    return /COULD_NOT_FIND_ANY_ROUTE|NO_ROUTES?_FOUND|TOKEN_NOT_TRADABLE|no routes? found|could not find any route/i.test(
      this.body,
    );
  }
}

export interface JupiterOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  log?: CallLog;
  now?: () => Date;
}

export function jupiterOptionsFromEnv(
  env: Record<string, string | undefined> = process.env,
  opts: Omit<JupiterOptions, "apiKey"> = {},
): JupiterOptions {
  const apiKey = env.JUPITER_API_KEY;
  return apiKey ? { ...opts, apiKey } : opts;
}

interface QuoteResponse {
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct: string;
}

/** Amounts must be non-negative base-10 integer strings; anything else is a bad upstream answer. */
function assertQuote(data: unknown): asserts data is QuoteResponse {
  const d = (data ?? {}) as Record<string, unknown>;
  for (const k of ["inAmount", "outAmount", "otherAmountThreshold"] as const) {
    const v = d[k];
    if (typeof v !== "string" || !/^\d+$/.test(v)) {
      throw new Error(`Jupiter quote has an invalid ${k}.`);
    }
    BigInt(v);
  }
  const impact = d.priceImpactPct;
  if (typeof impact !== "string" || impact.trim() === "" || !Number.isFinite(Number(impact))) {
    throw new Error("Jupiter quote has an invalid priceImpactPct.");
  }
}

/** Jupiter Swap API quote (server side; the key stays in a header). */
export async function jupiterQuote(req: QuoteRequest, opts: JupiterOptions = {}): Promise<Quote> {
  const qs = new URLSearchParams({
    inputMint: req.inputMint,
    outputMint: req.outputMint,
    amount: req.amount,
    swapMode: req.mode,
    slippageBps: String(req.slippageBps),
  });
  const { data, ref, at } = await call<QuoteResponse>(
    opts,
    "/quote",
    `/quote?${qs}`,
    { method: "GET" },
    Object.fromEntries(qs),
  );
  assertQuote(data);
  return {
    request: req,
    inAmount: figure(data.inAmount, "base-units", [ref]),
    outAmount: figure(data.outAmount, "base-units", [ref]),
    otherAmountThreshold: data.otherAmountThreshold,
    priceImpactPct: Number(data.priceImpactPct),
    expiresAt: new Date(at.getTime() + QUOTE_TTL_MS).toISOString(),
    raw: data,
  };
}

/**
 * Unsigned swap transaction for `quote`. An expired quote is refreshed first; if the fresh quote
 * is worse than the old one's slippage bound, this throws instead of building.
 */
export async function buildSwapTx(
  quote: Quote,
  userPublicKey: string,
  opts: JupiterOptions = {},
  /** Unwrap SOL output to native lamports (donations send native SOL, not WSOL). */
  unwrapSol = false,
): Promise<UnsignedTx> {
  const now = opts.now?.() ?? new Date();
  let q = quote;
  if (Date.parse(quote.expiresAt) <= now.getTime()) {
    q = await jupiterQuote(quote.request, opts);
    // The refreshed execution threshold must not be looser than the one the user reviewed:
    // ExactIn: minimum output may not fall. ExactOut: maximum input may not rise.
    const was = BigInt(quote.otherAmountThreshold);
    const now2 = BigInt(q.otherAmountThreshold);
    const relaxed = quote.request.mode === "ExactIn" ? now2 < was : now2 > was;
    if (relaxed) {
      throw new Error(
        "The price moved beyond the slippage limit: the refreshed quote allows a worse result than the one you reviewed. Review the new quote.",
      );
    }
  }
  const { data, at } = await call<{ swapTransaction: string; lastValidBlockHeight: number }>(
    opts,
    "/swap",
    "/swap",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: q.raw,
        userPublicKey,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: "auto",
        ...(unwrapSol ? { wrapAndUnwrapSol: true } : {}),
      }),
    },
    { userPublicKey },
  );
  return {
    base64: data.swapTransaction,
    summary: swapSummary(q),
    expiresAt: new Date(at.getTime() + 60_000).toISOString(),
  };
}

function swapSummary(q: Quote): string {
  const { inputMint, outputMint, slippageBps, mode } = q.request;
  const slip = `max slippage ${slippageBps / 100}%`;
  return mode === "ExactIn"
    ? `Swap exactly ${q.inAmount.value} base units of ${inputMint} for at least ${q.otherAmountThreshold} base units of ${outputMint} (${slip}).`
    : `Swap at most ${q.otherAmountThreshold} base units of ${inputMint} for exactly ${q.outAmount.value} base units of ${outputMint} (${slip}).`;
}

async function call<T>(
  opts: JupiterOptions,
  endpoint: string,
  path: string,
  init: RequestInit,
  params: Record<string, string>,
): Promise<{ data: T; ref: CallRef; at: Date }> {
  const f = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? new CallLog();
  const requestedAt = now();
  const started = Date.now();
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  if (opts.apiKey) headers.set("x-api-key", opts.apiKey);
  const res = await f(`${opts.baseUrl ?? JUPITER_BASE_URL}${path}`, { ...init, headers });
  const base = {
    source: "jupiter" as const,
    endpoint,
    params,
    requestedAt: requestedAt.toISOString(),
    respondedAt: now().toISOString(),
    status: res.status,
    durationMs: Date.now() - started,
    cacheHit: false,
  };
  if (!res.ok) {
    log.add({ ...base, error: `HTTP ${res.status}` });
    const body = await res.text().catch(() => "");
    throw new JupiterHttpError(endpoint, res.status, body.slice(0, 500));
  }
  const data = (await res.json()) as T;
  const entry = log.add(base);
  return { data, ref: CallLog.ref(entry), at: requestedAt };
}
