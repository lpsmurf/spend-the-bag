/**
 * Agents prepare, users sign (constitution III). Helpers return unsigned transactions; nothing in
 * core accepts a private key, a seed or a Keypair.
 */
export interface UnsignedTx {
  /** Base64 serialised v0 transaction with no signatures. */
  base64: string;
  /** Plain-language description shown before the wallet opens. */
  summary: string;
  /** ISO 8601 UTC; after this the app re-quotes or rebuilds. */
  expiresAt: string;
}

export interface TxLookup {
  signature: string;
  status: "confirmed" | "finalized" | "failed" | "not_found";
  blockTime?: string;
  feePayer?: string;
  memo?: string;
  /** Net token balance change per owner and mint (post minus pre), base units. */
  tokenBalanceChanges: { owner: string; mint: string; rawDelta: string }[];
}

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** Native SOL is valued, quoted and swapped as wrapped SOL. */
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
