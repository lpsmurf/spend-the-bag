import "server-only";
import { ConfigError } from "@long-tail/core/server";
import { type NextRequest, NextResponse } from "next/server";
import { CryptorefillsError } from "./cryptorefills-mcp";
import { GiveError } from "./give";
import { PayError } from "./pay";
import { allow } from "./rate-limit";

const NO_STORE = { "cache-control": "no-store" };

export function clientKey(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

/** Runs a handler with a per-client rate limit and maps known errors to user-facing messages. */
export async function respond(
  req: NextRequest,
  bucket: string,
  limit: number,
  fn: () => Promise<unknown>,
): Promise<NextResponse> {
  if (!allow(`${bucket}:${clientKey(req)}`, limit))
    return NextResponse.json(
      { error: "Too many requests. Try again in a minute." },
      { status: 429 },
    );
  try {
    return NextResponse.json(await fn(), { headers: NO_STORE });
  } catch (err) {
    if (err instanceof PayError || err instanceof GiveError)
      return NextResponse.json({ error: err.message }, { status: 400, headers: NO_STORE });
    if (err instanceof CryptorefillsError)
      return NextResponse.json({ error: err.message }, { status: 502, headers: NO_STORE });
    if (err instanceof ConfigError)
      return NextResponse.json({ error: "The server is missing a key." }, { status: 500 });
    console.error(`${bucket} failed`, err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Something went wrong upstream. Try again." },
      { status: 502, headers: NO_STORE },
    );
  }
}

export async function jsonBody(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = (await req.json()) as unknown;
    if (b && typeof b === "object") return b as Record<string, unknown>;
  } catch {}
  throw new PayError("Bad request.");
}
