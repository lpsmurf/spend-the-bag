import type { NextRequest } from "next/server";
import { GiveError, quoteGive } from "../../../../lib/server/give";
import { jsonBody, respond } from "../../../../lib/server/respond";

export const runtime = "nodejs";

/** The unsigned donation to a registry charity, fee on top, for the wallet to sign. */
export async function POST(req: NextRequest) {
  return respond(req, "give-quote", 6, async () => {
    const b = await jsonBody(req);
    if (typeof b.owner !== "string" || typeof b.charityId !== "string")
      throw new GiveError("Bad request.");
    return quoteGive({
      owner: b.owner,
      charityId: b.charityId,
      amountUsdc: b.amountUsdc,
    });
  });
}
