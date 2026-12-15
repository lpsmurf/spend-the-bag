import type { NextRequest } from "next/server";
import { PayError, swapOutcomes } from "../../../../lib/server/pay";
import { jsonBody, respond } from "../../../../lib/server/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Where each stored, wallet-signed swap stands: confirmed, failed, pending or expired. */
export async function POST(req: NextRequest) {
  return respond(req, "swap-outcome", 60, async () => {
    const b = await jsonBody(req);
    if (!Array.isArray(b.signed) || !b.signed.every((t) => typeof t === "string"))
      throw new PayError("Bad request.");
    return { states: await swapOutcomes(b.signed as string[]) };
  });
}
