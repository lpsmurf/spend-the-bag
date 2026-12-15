import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

/**
 * DUST airdrop, prepared and never signed (constitution III). Turns points per wallet into
 * UNSIGNED batched SPL transfers from the treasury; the treasury owner signs them in their own
 * wallet or CLI. Nothing here loads, asks for or holds a key.
 *
 * Only a package import, so scripts/dust-airdrop.ts can load it under plain Node.
 */

export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
/** Recipients per transaction: keeps each one well under the 1232-byte limit. */
export const DEFAULT_PER_TX = 8;

/** A decimal amount ("1", "0.5") in base units of a mint with `decimals`. Throws on bad input. */
export function toBase(amount: string, decimals: number): bigint {
  const m = /^(\d{1,18})(?:\.(\d+))?$/.exec(amount.trim());
  if (!m || !Number.isInteger(decimals) || decimals < 0 || decimals > 18)
    throw new Error(`Bad amount "${amount}".`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error(`"${amount}" has more than ${decimals} decimals.`);
  return (
    BigInt(m[1] as string) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0")
  );
}

export interface Allocation {
  wallet: string;
  points: number;
  /** Token base units. */
  amount: bigint;
}

/** `rate` tokens per point, exact integer maths; wallets that would get 0 are left out. */
export function allocate(
  rows: { wallet: string; points: number }[],
  rate: string,
  decimals: number,
): Allocation[] {
  const perPoint = toBase(rate, decimals);
  return rows
    .filter((r) => Number.isSafeInteger(r.points) && r.points > 0)
    .map((r) => ({ ...r, amount: BigInt(r.points) * perPoint }))
    .filter((r) => r.amount > 0n);
}

export function batches<T>(items: T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error("Batch size must be at least 1.");
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function ata(owner: string, mint: string, tokenProgram: string): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      new PublicKey(owner).toBuffer(),
      new PublicKey(tokenProgram).toBuffer(),
      new PublicKey(mint).toBuffer(),
    ],
    new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID),
  )[0];
}

export function toCsv(rows: Allocation[], decimals: number): string {
  const ui = (a: bigint) => {
    const s = a.toString().padStart(decimals + 1, "0");
    return decimals === 0 ? s : `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
  };
  return [
    "wallet,points,amount",
    ...rows.map((r) => `${r.wallet},${r.points},${ui(r.amount)}`),
  ].join("\n");
}

/**
 * One unsigned v0 transaction per batch, fee payer the treasury: for each recipient, create their
 * token account if missing (idempotent, rent paid by the treasury), then TransferChecked.
 */
export function buildAirdropTxs(args: {
  mint: string;
  treasury: string;
  tokenProgram: string;
  decimals: number;
  rows: Allocation[];
  blockhash: string;
  perTx?: number;
}): string[] {
  const mint = new PublicKey(args.mint);
  const treasury = new PublicKey(args.treasury);
  const program = new PublicKey(args.tokenProgram);
  const source = ata(args.treasury, args.mint, args.tokenProgram);
  return batches(args.rows, args.perTx ?? DEFAULT_PER_TX).map((batch) => {
    const ixs: TransactionInstruction[] = [];
    for (const r of batch) {
      const owner = new PublicKey(r.wallet);
      const dest = ata(r.wallet, args.mint, args.tokenProgram);
      ixs.push(
        new TransactionInstruction({
          programId: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID),
          keys: [
            { pubkey: treasury, isSigner: true, isWritable: true },
            { pubkey: dest, isSigner: false, isWritable: true },
            { pubkey: owner, isSigner: false, isWritable: false },
            { pubkey: mint, isSigner: false, isWritable: false },
            { pubkey: new PublicKey(SYSTEM_PROGRAM_ID), isSigner: false, isWritable: false },
            { pubkey: program, isSigner: false, isWritable: false },
          ],
          // CreateIdempotent
          data: Buffer.from([1]),
        }),
      );
      const data = Buffer.alloc(10);
      data[0] = 12; // TransferChecked
      data.writeBigUInt64LE(r.amount, 1);
      data[9] = args.decimals;
      ixs.push(
        new TransactionInstruction({
          programId: program,
          keys: [
            { pubkey: source, isSigner: false, isWritable: true },
            { pubkey: mint, isSigner: false, isWritable: false },
            { pubkey: dest, isSigner: false, isWritable: true },
            { pubkey: treasury, isSigner: true, isWritable: false },
          ],
          data,
        }),
      );
    }
    const message = new TransactionMessage({
      payerKey: treasury,
      recentBlockhash: args.blockhash,
      instructions: ixs,
    }).compileToV0Message();
    return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  });
}
