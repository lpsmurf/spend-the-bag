import { ConfigError, InvalidAddressError } from "@long-tail/core/server";
import { type NextRequest, NextResponse } from "next/server";
import { CURRENCIES } from "../../../lib/currency";
import { getHoldingsCached } from "../../../lib/server/holdings";
import { allow, BudgetExceededError } from "../../../lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!allow(ip))
    return NextResponse.json(
      { error: "Too many requests. Try again in a minute." },
      { status: 429 },
    );

  const params = req.nextUrl.searchParams;
  const currency = (params.get("currency") ?? "USD").toUpperCase();
  if (!(CURRENCIES as readonly string[]).includes(currency)) {
    return NextResponse.json({ error: `Unsupported currency ${currency}.` }, { status: 400 });
  }
  const owner =
    params.get("sample") === "1" ? process.env.SAMPLE_WALLET_ADDRESS : params.get("owner");
  if (!owner || !BASE58_ADDRESS.test(owner)) {
    return NextResponse.json(
      {
        error:
          params.get("sample") === "1"
            ? "No sample wallet is configured."
            : "That is not a Solana address.",
      },
      { status: 400 },
    );
  }

  const walletLimit = Number(process.env.HOLDINGS_WALLET_PER_MINUTE) || 10;
  if (!allow(`wallet:${owner}`, walletLimit))
    return NextResponse.json(
      { error: "This wallet was checked a lot just now. Try again in a minute." },
      { status: 429 },
    );

  try {
    return NextResponse.json(
      await getHoldingsCached(owner, currency, process.env, undefined, Date.now(), {
        refresh: params.get("refresh") === "1",
      }),
      {
        headers: { "cache-control": "no-store" },
      },
    );
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      return NextResponse.json(
        { error: "We are busy right now and cannot fetch fresh prices. Try again in a minute." },
        { status: 429 },
      );
    }
    if (err instanceof ConfigError) {
      return NextResponse.json(
        { error: "The server is missing its CoinGecko key." },
        { status: 500 },
      );
    }
    if (err instanceof InvalidAddressError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("holdings failed", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Holdings are unavailable right now. Try again in a minute." },
      { status: 502 },
    );
  }
}
