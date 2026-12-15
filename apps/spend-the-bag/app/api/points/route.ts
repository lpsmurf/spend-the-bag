import { type NextRequest, NextResponse } from "next/server";
import { readPoints } from "../../../lib/server/points";
import { allow } from "../../../lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** DUST points of `owner`, rebuilt from chain. */
export async function GET(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const owner = req.nextUrl.searchParams.get("owner");
  if (!owner || !BASE58_ADDRESS.test(owner))
    return NextResponse.json({ error: "That is not a Solana address." }, { status: 400 });
  if (!allow(`points:${ip}`, 6) || !allow(`points-wallet:${owner}`, 3))
    return NextResponse.json(
      { error: "Too many requests. Try again in a minute." },
      { status: 429 },
    );
  try {
    return NextResponse.json(await readPoints(owner), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    console.error("points failed", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Could not read points right now. Try again." },
      { status: 502 },
    );
  }
}
