import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getUtf8Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { type RpcOptions, rpc } from "./rpc";
import { MEMO_PROGRAM_ID, type UnsignedTx } from "./types";

/** Memo text limit we enforce, well under the transaction size limit. */
export const MAX_MEMO_BYTES = 400;

/**
 * Unsigned v0 transaction whose only instruction is a Memo with `text`, signed later by `feePayer`'s
 * wallet. Nothing here touches a key (constitution III).
 */
export async function buildMemoTx(
  text: string,
  feePayer: string,
  opts: RpcOptions,
): Promise<UnsignedTx> {
  const data = getUtf8Encoder().encode(text);
  if (data.length > MAX_MEMO_BYTES)
    throw new Error(`Memo is ${data.length} bytes; max ${MAX_MEMO_BYTES}.`);
  const { result } = await rpc<{
    value: { blockhash: string; lastValidBlockHeight: number };
  }>("getLatestBlockhash", [{ commitment: "confirmed" }], opts);
  const payer = address(feePayer);
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: result.value.blockhash as Parameters<
            typeof setTransactionMessageLifetimeUsingBlockhash
          >[0]["blockhash"],
          lastValidBlockHeight: BigInt(result.value.lastValidBlockHeight),
        },
        m,
      ),
    (m) =>
      appendTransactionMessageInstruction(
        {
          programAddress: address(MEMO_PROGRAM_ID),
          accounts: [{ address: payer, role: AccountRole.READONLY_SIGNER }],
          data,
        },
        m,
      ),
  );
  const tx = compileTransaction(message);
  const now = opts.now?.() ?? new Date();
  return {
    base64: getBase64EncodedWireTransaction(tx),
    summary: `Write a memo on Solana from ${feePayer}: "${text}". Costs only the network fee.`,
    // A blockhash stays valid for about 60-90 s.
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  };
}
