import type { NextRequest } from "next/server";
import { PayError, quoteOrder } from "../../../../lib/server/pay";
import { jsonBody, respond } from "../../../../lib/server/respond";

export const runtime = "nodejs";

/** Checks and creates the order (Cryptorefills MCP), then returns the unsigned USDC payment. */
export async function POST(req: NextRequest) {
  return respond(req, "quote", 6, async () => {
    const b = await jsonBody(req);
    const { owner, country, productId, value, email, planUsdc } = b;
    if (
      typeof owner !== "string" ||
      typeof country !== "string" ||
      !/^[A-Z]{2}$/.test(country) ||
      typeof productId !== "string" ||
      typeof value !== "number" ||
      typeof email !== "string" ||
      typeof planUsdc !== "number"
    )
      throw new PayError("Bad request.");
    return quoteOrder({ owner, country, productId, value, email, planUsdc });
  });
}
