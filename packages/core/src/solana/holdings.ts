import type { Holding } from "../valuation";
import { malformedResult, type RpcOptions, rpc } from "./rpc";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./types";

const METHOD = "getTokenAccountsByOwner";

interface TokenAccountInfo {
  mint: string;
  tokenAmount: { amount: string; decimals: number };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Validates a getTokenAccountsByOwner result: `value` must be an array (an upstream failure must
 * never look like an empty wallet) and every entry must carry a mint and an integer base-unit amount.
 */
function parseAccounts(result: unknown): TokenAccountInfo[] {
  if (!isObj(result) || !Array.isArray(result.value)) throw malformedResult(METHOD);
  return result.value.map((acc: unknown) => {
    const info =
      isObj(acc) && isObj(acc.account) && isObj(acc.account.data) && isObj(acc.account.data.parsed)
        ? acc.account.data.parsed.info
        : undefined;
    if (!isObj(info) || typeof info.mint !== "string" || info.mint === "") {
      throw malformedResult(METHOD);
    }
    const ta = info.tokenAmount;
    if (
      !isObj(ta) ||
      typeof ta.amount !== "string" ||
      !/^\d+$/.test(ta.amount) ||
      typeof ta.decimals !== "number" ||
      !Number.isInteger(ta.decimals) ||
      ta.decimals < 0 ||
      ta.decimals > 255
    ) {
      throw malformedResult(METHOD);
    }
    return { mint: info.mint, tokenAmount: { amount: ta.amount, decimals: ta.decimals } };
  });
}

/** SPL Token and Token-2022 balances for `owner`, summed per mint, zero balances dropped. */
export async function getHoldings(owner: string, opts: RpcOptions): Promise<Holding[]> {
  const programs = [
    ["spl-token", TOKEN_PROGRAM_ID],
    ["token-2022", TOKEN_2022_PROGRAM_ID],
  ] as const;
  const byMint = new Map<string, Holding>();
  for (const [program, programId] of programs) {
    const { result, ref } = await rpc<unknown>(
      METHOD,
      [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
      opts,
      { owner, programId },
    );
    for (const { mint, tokenAmount } of parseAccounts(result)) {
      const prev = byMint.get(mint);
      const raw = BigInt(tokenAmount.amount) + BigInt(prev?.rawAmount ?? "0");
      const refs = [...(prev?.balanceRefs ?? [])];
      if (!refs.some((r) => r.callId === ref.callId)) refs.push(ref);
      byMint.set(mint, {
        mint,
        rawAmount: raw.toString(),
        decimals: tokenAmount.decimals,
        program: prev?.program ?? program,
        balanceRefs: refs,
      });
    }
  }
  return [...byMint.values()].filter((h) => h.rawAmount !== "0");
}

/** Base units to a UI number. Precision loss beyond ~15 significant digits is acceptable for display. */
export function uiAmount(h: Pick<Holding, "rawAmount" | "decimals">): number {
  return Number(h.rawAmount) / 10 ** h.decimals;
}
