import type { NextRequest } from "next/server";
import { PayError, submitSigned, txStatuses } from "../../../lib/server/pay";
import { jsonBody, respond } from "../../../lib/server/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Relays wallet-signed swap transactions to Solana. */
export async function POST(req: NextRequest) {
  return respond(req, "submit", 10, async () => {
    const b = await jsonBody(req);
    if (!Array.isArray(b.signed) || !b.signed.every((t) => typeof t === "string"))
      throw new PayError("Bad request.");
    return { signatures: await submitSigned(b.signed as string[]) };
  });
}

/** Confirmation state of relayed transactions, `?sigs=a,b`. */
export async function GET(req: NextRequest) {
  return respond(req, "status", 60, async () => {
    const sigs = (req.nextUrl.searchParams.get("sigs") ?? "").split(",").filter(Boolean);
    return { states: await txStatuses(sigs) };
  });
}
