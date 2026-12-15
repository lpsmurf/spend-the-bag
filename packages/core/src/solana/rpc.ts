import { CallLog } from "../calllog";
import type { CallRef } from "../figure";

export interface RpcOptions {
  rpcUrl: string;
  fetch?: typeof fetch;
  log?: CallLog;
  now?: () => Date;
}

export class RpcError extends Error {
  constructor(
    readonly method: string,
    message: string,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

/** RpcErrors built by this module: their messages contain only known-safe parts. */
const safeErrors = new WeakSet<RpcError>();

function safeError(method: string, detail: string): RpcError {
  const err = new RpcError(method, `RPC ${method}: ${detail}`);
  safeErrors.add(err);
  return err;
}

/** A malformed RPC result, for callers that validate the result shape. */
export function malformedResult(method: string): RpcError {
  return safeError(method, "malformed response");
}

/**
 * Minimal Solana JSON-RPC call that records a call log entry (source `solana-rpc`, endpoint = the
 * method). Neither the RPC URL nor any upstream text (error messages, fetch failures) ever reaches
 * the thrown error or the call log: hosted RPC URLs embed keys and upstreams echo them back in
 * arbitrary encodings. Errors carry only the method, HTTP status, numeric JSON-RPC code and a
 * fixed category.
 */
export async function rpc<T>(
  method: string,
  params: unknown[],
  opts: RpcOptions,
  logParams: Record<string, string> = {},
): Promise<{ result: T; ref: CallRef }> {
  const f = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? new CallLog();
  const requestedAt = now().toISOString();
  const started = Date.now();
  let status: number | undefined;
  try {
    let res: Response;
    try {
      res = await f(opts.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    } catch {
      throw safeError(method, "network_error");
    }
    status = res.status;
    if (!res.ok) throw safeError(method, `http_error ${res.status}`);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw malformedResult(method);
    }
    const body = parseEnvelope<T>(method, json);
    const entry = log.add({
      source: "solana-rpc",
      endpoint: method,
      params: logParams,
      requestedAt,
      respondedAt: now().toISOString(),
      status,
      durationMs: Date.now() - started,
      cacheHit: false,
    });
    return { result: body.result as T, ref: CallLog.ref(entry) };
  } catch (err) {
    const message =
      err instanceof RpcError && safeErrors.has(err) ? err.message : `RPC ${method}: rpc_failed`;
    log.add({
      source: "solana-rpc",
      endpoint: method,
      params: logParams,
      requestedAt,
      respondedAt: now().toISOString(),
      ...(status === undefined ? {} : { status }),
      durationMs: Date.now() - started,
      cacheHit: false,
      error: message,
    });
    // Always a fresh error with no cause: the original may carry upstream text in its stack.
    throw new RpcError(method, message);
  }
}

/**
 * Validates a JSON-RPC response envelope. An `error` object is an RpcError carrying only its numeric
 * code (never the upstream message); a body without an explicit `result` property is malformed
 * (never read as "no result"). `result: null` is valid.
 */
function parseEnvelope<T>(method: string, body: unknown): { result: T } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw malformedResult(method);
  }
  const env = body as { result?: unknown; error?: unknown };
  if (env.error !== undefined && env.error !== null) {
    const code = typeof env.error === "object" ? (env.error as { code?: unknown }).code : undefined;
    throw safeError(
      method,
      typeof code === "number" && Number.isSafeInteger(code) ? `rpc_error ${code}` : "rpc_error",
    );
  }
  if (!("result" in env)) throw malformedResult(method);
  return { result: env.result as T };
}
