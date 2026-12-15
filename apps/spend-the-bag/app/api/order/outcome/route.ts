import type { NextRequest } from "next/server";
import { PayError, paymentOutcome } from "../../../../lib/server/pay";
import { jsonBody, respond } from "../../../../lib/server/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whether a wallet-signed payment landed on chain, read by its own signature. */
export async function POST(req: NextRequest) {
  return respond(req, "outcome", 30, async () => {
    const { owner, signedTx } = await jsonBody(req);
    if (typeof owner !== "string" || typeof signedTx !== "string" || signedTx.length > 2000)
      throw new PayError("Bad request.");
    return paymentOutcome({ owner, signedTx });
  });
}
