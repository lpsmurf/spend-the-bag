import type { NextRequest } from "next/server";
import { buildSwaps, PayError, type SwapLeg } from "../../../lib/server/pay";
import { jsonBody, respond } from "../../../lib/server/respond";

export const runtime = "nodejs";

/** Unsigned Jupiter swaps into USDC for the planned legs. The wallet signs them. */
export async function POST(req: NextRequest) {
  return respond(req, "swap", 10, async () => {
    const b = await jsonBody(req);
    if (typeof b.owner !== "string" || !Array.isArray(b.legs)) throw new PayError("Bad request.");
    return buildSwaps(b.owner, b.legs as SwapLeg[]);
  });
}
