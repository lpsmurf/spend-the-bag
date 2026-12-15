import type { NextRequest } from "next/server";
import { PayError, payOrder } from "../../../../lib/server/pay";
import { jsonBody, respond } from "../../../../lib/server/respond";

export const runtime = "nodejs";

/** Sends the wallet-signed USDC payment for an order (checked to be the payment we built). */
export async function POST(req: NextRequest) {
  return respond(req, "pay", 6, async () => {
    const { owner, signedTx } = await jsonBody(req);
    if (typeof owner !== "string" || typeof signedTx !== "string" || signedTx.length > 2000)
      throw new PayError("Bad request.");
    return payOrder({ owner, signedTx });
  });
}
