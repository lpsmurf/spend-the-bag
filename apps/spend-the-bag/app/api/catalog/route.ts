import { type NextRequest, NextResponse } from "next/server";
import { demoCatalog } from "../../../lib/catalog";
import { catalogFromEnv } from "../../../lib/server/catalog-live";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const country = (req.nextUrl.searchParams.get("country") ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country))
    return NextResponse.json({ error: "Country must be a 2-letter code." }, { status: 400 });
  const catalog = catalogFromEnv(process.env);
  try {
    return NextResponse.json(
      { provider: catalog.id, live: catalog.live, products: await catalog.list(country) },
      { headers: { "cache-control": "public, max-age=600" } },
    );
  } catch (err) {
    console.error("catalog failed", err instanceof Error ? err.message : err);
    // Cryptorefills unreachable: show the demo, marked as such, with payment off. Short cache, so
    // the live catalog comes back on its own once the provider answers.
    return NextResponse.json(
      {
        provider: demoCatalog.id,
        live: false,
        unavailable: true,
        products: await demoCatalog.list(country),
      },
      { headers: { "cache-control": "public, max-age=60" } },
    );
  }
}
