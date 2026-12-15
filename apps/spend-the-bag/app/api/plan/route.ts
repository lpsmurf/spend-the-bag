import { ConfigError } from "@long-tail/core/server";
import { type NextRequest, NextResponse } from "next/server";
import { CURRENCIES } from "../../../lib/currency";
import { buildPlan, PlanError } from "../../../lib/server/plan";
import { describePlanFailure } from "../../../lib/server/plan-failure";
import { allow } from "../../../lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!allow(`plan:${ip}`, 10))
    return NextResponse.json(
      { error: "Too many requests. Try again in a minute." },
      { status: 429 },
    );
  const p = req.nextUrl.searchParams;
  const owner = p.get("sample") === "1" ? process.env.SAMPLE_WALLET_ADDRESS : p.get("owner");
  const currency = (p.get("currency") ?? "USD").toUpperCase();
  const country = (p.get("country") ?? "").toUpperCase();
  const denomination = Number(p.get("denomination"));
  const productId = p.get("product") ?? "";
  if (!owner || !BASE58_ADDRESS.test(owner))
    return NextResponse.json({ error: "That is not a Solana address." }, { status: 400 });
  if (
    !(CURRENCIES as readonly string[]).includes(currency) ||
    !/^[A-Z]{2}$/.test(country) ||
    !Number.isFinite(denomination)
  ) {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  try {
    return NextResponse.json(
      await buildPlan({ owner, productId, denomination, currency, country }),
      {
        headers: { "cache-control": "no-store" },
      },
    );
  } catch (err) {
    if (err instanceof PlanError) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof ConfigError)
      return NextResponse.json(
        { error: "The server is missing its CoinGecko key." },
        { status: 500 },
      );
    console.error("plan failed", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: describePlanFailure(err) }, { status: 502 });
  }
}
