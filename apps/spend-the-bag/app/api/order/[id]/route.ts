import type { NextRequest } from "next/server";
import { orderStatus } from "../../../../lib/server/pay";
import { respond } from "../../../../lib/server/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Order state and, once delivered, the card. `?ot=` is the buyer's own order token. Never cached. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return respond(req, "order", 30, async () =>
    orderStatus((await ctx.params).id, req.nextUrl.searchParams.get("ot") ?? ""),
  );
}
