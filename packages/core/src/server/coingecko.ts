import { CallLog, type CallLogEntry } from "../calllog";
import type { CallRef } from "../figure";

export const COINGECKO_PRO_BASE_URL = "https://pro-api.coingecko.com/api/v3";
const KEY_HEADER = "x-cg-pro-api-key";

/** Default cache lifetimes (specs/000-core FR-004). */
export const TTL = {
  price: 30_000,
  pools: 60_000,
  rates: 300_000,
  tokenInfo: 3_600_000,
  history: 86_400_000,
} as const;

export type QueryValue = string | number | boolean | undefined;

export interface CoinGeckoClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  log?: CallLog;
  now?: () => Date;
  cache?: Map<string, CacheEntry>;
  /** Retries after a 429, a 5xx or a network error. Default 3. */
  maxRetries?: number;
  /** Requests per minute allowed by the plan. Default 500 (Analyst). */
  rpm?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface CacheEntry {
  expiresAt: number;
  data: unknown;
  ref: CallRef;
  /** The original (network) call, adopted into each consuming client's log. */
  entry: CallLogEntry;
}

export interface CoinGeckoResult<T> {
  data: T;
  ref: CallRef;
}

export class CoinGeckoError extends Error {
  constructor(
    readonly status: number,
    readonly endpoint: string,
    message: string,
  ) {
    super(message);
    this.name = "CoinGeckoError";
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Server-only CoinGecko Pro client (constitution II). The key travels in a header and never
 * appears in a URL, a log entry or an error message. Every request is logged (constitution I).
 *
 * Retries 429, 5xx and network errors with backoff (honouring Retry-After), and keeps under the
 * plan's requests per minute with a sliding window.
 */
export class CoinGeckoClient {
  readonly log: CallLog;
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #cache: Map<string, CacheEntry>;
  readonly #maxRetries: number;
  readonly #rpm: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #sent: number[] = [];

  constructor(opts: CoinGeckoClientOptions) {
    if (!opts.apiKey) throw new ConfigError("COINGECKO_API_KEY is not set.");
    this.#apiKey = opts.apiKey;
    this.#baseUrl = opts.baseUrl ?? COINGECKO_PRO_BASE_URL;
    this.#fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.#now = opts.now ?? (() => new Date());
    this.#cache = opts.cache ?? new Map();
    this.log = opts.log ?? new CallLog();
    this.#maxRetries = opts.maxRetries ?? 3;
    this.#rpm = opts.rpm ?? 500;
    this.#sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  static fromEnv(
    env: Record<string, string | undefined> = process.env,
    opts: Omit<CoinGeckoClientOptions, "apiKey"> = {},
  ): CoinGeckoClient {
    const apiKey = env.COINGECKO_API_KEY;
    if (!apiKey) {
      throw new ConfigError(
        "COINGECKO_API_KEY is not set. Copy .env.example to .env.local and add your key.",
      );
    }
    return new CoinGeckoClient({ ...opts, apiKey });
  }

  /**
   * GET `endpoint` (a path template such as `/coins/{id}/market_chart/range`), filling
   * `{placeholders}` from `path` and adding `query`. Cached for `ttlMs` when given.
   */
  async get<T>(
    endpoint: string,
    path: Record<string, string> = {},
    query: Record<string, QueryValue> = {},
    ttlMs = 0,
  ): Promise<CoinGeckoResult<T>> {
    const params = flatten(path, query);
    const cacheKey = `${endpoint}?${new URLSearchParams(sorted(params)).toString()}`;
    const now = this.#now();

    const hit = ttlMs > 0 ? this.#cache.get(cacheKey) : undefined;
    if (hit && hit.expiresAt > now.getTime()) {
      this.log.adopt(hit.entry);
      this.log.add({
        source: "coingecko",
        endpoint,
        params,
        requestedAt: now.toISOString(),
        cacheHit: true,
        reusedCallId: hit.ref.callId,
      });
      return { data: hit.data as T, ref: hit.ref };
    }

    const url = this.#url(endpoint, path, query);
    for (let attempt = 0; ; attempt++) {
      await this.#throttle();
      const requestedAt = this.#now().toISOString();
      const started = Date.now();
      let status: number | undefined;
      let retryAfterMs: number | undefined;
      try {
        const res = await this.#fetch(url, {
          headers: { accept: "application/json", [KEY_HEADER]: this.#apiKey },
        });
        status = res.status;
        if (!res.ok) {
          const ra = Number(res.headers.get("retry-after"));
          if (Number.isFinite(ra) && ra > 0) retryAfterMs = ra * 1000;
          throw new CoinGeckoError(
            res.status,
            endpoint,
            `CoinGecko ${endpoint} returned ${res.status}`,
          );
        }
        const data = (await res.json()) as T;
        const entry = this.log.add({
          source: "coingecko",
          endpoint,
          params,
          requestedAt,
          respondedAt: this.#now().toISOString(),
          status,
          durationMs: Date.now() - started,
          cacheHit: false,
        });
        const ref = CallLog.ref(entry);
        if (ttlMs > 0)
          this.#cache.set(cacheKey, { expiresAt: now.getTime() + ttlMs, data, ref, entry });
        return { data, ref };
      } catch (err) {
        const message = this.#redact(err instanceof Error ? err.message : String(err));
        this.log.add({
          source: "coingecko",
          endpoint,
          params,
          requestedAt,
          respondedAt: this.#now().toISOString(),
          ...(status === undefined ? {} : { status }),
          durationMs: Date.now() - started,
          cacheHit: false,
          error: message,
        });
        const retryable = status === undefined || status === 429 || status >= 500;
        if (retryable && attempt < this.#maxRetries) {
          await this.#sleep(retryAfterMs ?? 500 * 2 ** attempt);
          continue;
        }
        if (err instanceof CoinGeckoError) throw err;
        throw new CoinGeckoError(status ?? 0, endpoint, message);
      }
    }
  }

  /** Sliding one-minute window: wait until a slot is free. */
  async #throttle(): Promise<void> {
    for (;;) {
      const t = this.#now().getTime();
      while (this.#sent.length > 0 && (this.#sent[0] ?? 0) <= t - 60_000) this.#sent.shift();
      if (this.#sent.length < this.#rpm) {
        this.#sent.push(t);
        return;
      }
      await this.#sleep((this.#sent[0] ?? t) + 60_000 - t);
    }
  }

  #url(endpoint: string, path: Record<string, string>, query: Record<string, QueryValue>): string {
    const filled = endpoint.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = path[name];
      if (value === undefined) throw new Error(`Missing path parameter "${name}" for ${endpoint}`);
      return encodeURIComponent(value).replace(/%2C/gi, ",");
    });
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v));
    const tail = qs.toString();
    return `${this.#baseUrl}${filled}${tail ? `?${tail}` : ""}`;
  }

  #redact(text: string): string {
    return text.split(this.#apiKey).join("[redacted]");
  }
}

function flatten(path: Record<string, string>, query: Record<string, QueryValue>) {
  const out: Record<string, string> = { ...path };
  for (const [k, v] of Object.entries(query)) if (v !== undefined) out[k] = String(v);
  return out;
}

function sorted(params: Record<string, string>): [string, string][] {
  return Object.entries(params).sort(([a], [b]) => a.localeCompare(b));
}
