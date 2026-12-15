import { malformedResult, type RpcOptions, rpc } from "./rpc";
import type { TxLookup } from "./types";

interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}

interface ParsedIx {
  program?: string;
  programId?: string;
  parsed?: unknown;
}

interface RpcTx {
  blockTime: number | null;
  meta: {
    err: unknown;
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
    innerInstructions?: { instructions: ParsedIx[] }[];
    logMessages?: string[];
  } | null;
  transaction: {
    message: {
      accountKeys: { pubkey: string; signer: boolean }[];
      instructions: ParsedIx[];
    };
  };
}

/** Status, block time, fee payer, memo and net token balance changes of `signature`. */
export async function getTransaction(signature: string, opts: RpcOptions): Promise<TxLookup> {
  const { result: raw } = await rpc<unknown>(
    "getTransaction",
    [
      signature,
      { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
    ],
    opts,
    { signature },
  );
  // Only an explicit null means "not found"; any other non-object result is a malformed response.
  if (raw === null) return { signature, status: "not_found", tokenBalanceChanges: [] };
  const result = parseTx(raw);

  const ixs = [
    ...result.transaction.message.instructions,
    ...(result.meta?.innerInstructions ?? []).flatMap((i) => i.instructions),
  ];
  const memo = ixs.find((ix) => ix.program === "spl-memo" && typeof ix.parsed === "string")
    ?.parsed as string | undefined;

  const out: TxLookup = {
    signature,
    status: result.meta?.err != null ? "failed" : "confirmed",
    tokenBalanceChanges: balanceChanges(
      result.meta?.preTokenBalances ?? [],
      result.meta?.postTokenBalances ?? [],
    ),
  };
  if (result.blockTime !== null) out.blockTime = new Date(result.blockTime * 1000).toISOString();
  const payer = result.transaction.message.accountKeys[0]?.pubkey;
  if (payer) out.feePayer = payer;
  if (memo !== undefined) out.memo = memo;
  return out;
}

function balanceChanges(pre: TokenBalance[], post: TokenBalance[]) {
  const deltas = new Map<string, { owner: string; mint: string; raw: bigint }>();
  const apply = (b: TokenBalance, sign: 1n | -1n) => {
    const owner = b.owner ?? `account#${b.accountIndex}`;
    const key = `${owner}|${b.mint}`;
    const cur = deltas.get(key) ?? { owner, mint: b.mint, raw: 0n };
    cur.raw += sign * BigInt(b.uiTokenAmount.amount);
    deltas.set(key, cur);
  };
  for (const b of pre) apply(b, -1n);
  for (const b of post) apply(b, 1n);
  return [...deltas.values()]
    .filter((d) => d.raw !== 0n)
    .map((d) => ({ owner: d.owner, mint: d.mint, rawDelta: d.raw.toString() }));
}

const METHOD = "getTransaction";

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isIx = (v: unknown): v is ParsedIx =>
  isObj(v) &&
  (v.program === undefined || typeof v.program === "string") &&
  (v.programId === undefined || typeof v.programId === "string");

const isBalance = (v: unknown): v is TokenBalance =>
  isObj(v) &&
  typeof v.accountIndex === "number" &&
  Number.isInteger(v.accountIndex) &&
  typeof v.mint === "string" &&
  (v.owner === undefined || typeof v.owner === "string") &&
  isObj(v.uiTokenAmount) &&
  typeof v.uiTokenAmount.amount === "string" &&
  /^\d+$/.test(v.uiTokenAmount.amount);

const optArray = <T>(v: unknown, item: (x: unknown) => x is T): boolean =>
  v === undefined || v === null || (Array.isArray(v) && v.every(item));

/** Unix seconds that convert to a representable Date, so toISOString can never throw. */
const validBlockTime = (v: unknown): boolean =>
  typeof v === "number" && Number.isInteger(v) && !Number.isNaN(new Date(v * 1000).getTime());

/** null = success; a failure is a TransactionError object (e.g. {InstructionError:[..]}) or string. */
const validErr = (v: unknown): boolean =>
  v === null || (typeof v === "string" && v !== "") || isObj(v);

/** Validates a non-null getTransaction result; anything off-shape is an RpcError, never not_found. */
function parseTx(raw: unknown): RpcTx {
  if (!isObj(raw)) throw malformedResult(METHOD);
  const { blockTime, meta, transaction } = raw;
  const message = isObj(transaction) ? transaction.message : undefined;
  const ok =
    (blockTime === null || validBlockTime(blockTime)) &&
    (meta === null ||
      (isObj(meta) &&
        "err" in meta &&
        validErr(meta.err) &&
        optArray(meta.preTokenBalances, isBalance) &&
        optArray(meta.postTokenBalances, isBalance) &&
        optArray(
          meta.innerInstructions,
          (i): i is { instructions: ParsedIx[] } =>
            isObj(i) && Array.isArray(i.instructions) && i.instructions.every(isIx),
        ))) &&
    isObj(message) &&
    Array.isArray(message.accountKeys) &&
    message.accountKeys.every((k) => isObj(k) && typeof k.pubkey === "string") &&
    Array.isArray(message.instructions) &&
    message.instructions.every(isIx);
  if (!ok) throw malformedResult(METHOD);
  return raw as unknown as RpcTx;
}
