import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
  getU32Encoder,
  getU64Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { type RpcOptions, rpc } from "./rpc";
import { TOKEN_PROGRAM_ID, type UnsignedTx, USDC_MINT } from "./types";

export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
/** CAIP-2 id of Solana mainnet, as x402 payment requirements spell it. */
export const SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

/** Compute settings the x402 "exact" scheme on Solana expects, in this order. */
const CU_LIMIT = 200_000;
const CU_PRICE_MICRO_LAMPORTS = 1000n;
const USDC_DECIMALS = 6;
const TRANSFER_CHECKED = 12;

/** Associated token account of `owner` for `mint` under the classic token program. */
export async function associatedTokenAddress(owner: string, mint: string): Promise<Address> {
  const enc = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM_ID),
    seeds: [
      enc.encode(address(owner)),
      enc.encode(address(TOKEN_PROGRAM_ID)),
      enc.encode(address(mint)),
    ],
  });
  return ata;
}

export interface X402TransferArgs {
  /** The user's wallet: owns the USDC and partial-signs. */
  owner: string;
  /** Recipient OWNER from the payment requirements; the destination ATA is derived from it. */
  payTo: string;
  /** Facilitator key from `extra.feePayer`: pays the network fee and signs at settlement. */
  feePayer: string;
  /** USDC base units. */
  amount: bigint;
  blockhash: string;
  lastValidBlockHeight: bigint;
}

/**
 * Builds, without any key, the x402 "exact" payment on Solana: exactly three instructions
 * (compute limit, compute price, USDC TransferChecked) with the facilitator as fee payer. The
 * user's wallet adds its signature; the facilitator adds the fee payer's at settlement.
 */
export async function buildX402UsdcTransfer(args: X402TransferArgs): Promise<string> {
  if (args.amount <= 0n) throw new Error("Payment amount must be positive.");
  const owner = address(args.owner);
  const mint = address(USDC_MINT);
  const source = await associatedTokenAddress(args.owner, USDC_MINT);
  const dest = await associatedTokenAddress(args.payTo, USDC_MINT);
  const limit = new Uint8Array(5);
  limit[0] = 2;
  limit.set(getU32Encoder().encode(CU_LIMIT), 1);
  const price = new Uint8Array(9);
  price[0] = 3;
  price.set(getU64Encoder().encode(CU_PRICE_MICRO_LAMPORTS), 1);
  const transfer = new Uint8Array(10);
  transfer[0] = TRANSFER_CHECKED;
  transfer.set(getU64Encoder().encode(args.amount), 1);
  transfer[9] = USDC_DECIMALS;

  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(args.feePayer), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: args.blockhash as Parameters<
            typeof setTransactionMessageLifetimeUsingBlockhash
          >[0]["blockhash"],
          lastValidBlockHeight: args.lastValidBlockHeight,
        },
        m,
      ),
    (m) =>
      appendTransactionMessageInstructions(
        [
          { programAddress: address(COMPUTE_BUDGET_PROGRAM_ID), data: limit },
          { programAddress: address(COMPUTE_BUDGET_PROGRAM_ID), data: price },
          {
            programAddress: address(TOKEN_PROGRAM_ID),
            accounts: [
              { address: source, role: AccountRole.WRITABLE },
              { address: mint, role: AccountRole.READONLY },
              { address: dest, role: AccountRole.WRITABLE },
              { address: owner, role: AccountRole.READONLY_SIGNER },
            ],
            data: transfer,
          },
        ],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

/** Fetches a finalized blockhash (accepted by every validator) and builds the payment. */
export async function prepareX402UsdcTransfer(
  args: Omit<X402TransferArgs, "blockhash" | "lastValidBlockHeight">,
  opts: RpcOptions,
): Promise<UnsignedTx> {
  const { result } = await rpc<{
    value: { blockhash: string; lastValidBlockHeight: number };
  }>("getLatestBlockhash", [{ commitment: "finalized" }], opts);
  const base64 = await buildX402UsdcTransfer({
    ...args,
    blockhash: result.value.blockhash,
    lastValidBlockHeight: BigInt(result.value.lastValidBlockHeight),
  });
  const now = opts.now?.() ?? new Date();
  return {
    base64,
    summary: `Pay ${(Number(args.amount) / 10 ** USDC_DECIMALS).toFixed(2)} USDC from ${args.owner} to ${args.payTo}. The merchant's payment service pays the network fee.`,
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  };
}

export interface X402TransferCheck {
  feePayer: string;
  owner: string;
  destination: string;
  mint: string;
  amount: bigint;
  /** True when the owner's signature slot is filled. */
  ownerSigned: boolean;
}

/**
 * Decodes a (partially signed) payment transaction and checks it has the x402 shape: three
 * instructions, compute budget first, then a USDC TransferChecked. Throws on anything else, so a
 * relayed transaction can't be swapped for a different one.
 */
export function inspectX402UsdcTransfer(base64: string): X402TransferCheck {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (msg.version !== 0) throw new Error("Expected a v0 transaction.");
  if ("addressTableLookups" in msg && (msg.addressTableLookups?.length ?? 0) > 0)
    throw new Error("Address lookup tables are not allowed in the payment.");
  const keys = msg.staticAccounts;
  const ixs = msg.instructions;
  if (ixs.length !== 3) throw new Error(`Expected 3 instructions, got ${ixs.length}.`);
  const program = (i: number) => keys[ixs[i]?.programAddressIndex ?? -1];
  if (program(0) !== COMPUTE_BUDGET_PROGRAM_ID || program(1) !== COMPUTE_BUDGET_PROGRAM_ID)
    throw new Error("The first two instructions must set the compute budget.");
  if (ixs[0]?.data?.[0] !== 2 || ixs[1]?.data?.[0] !== 3)
    throw new Error("Compute budget instructions are out of order.");
  if (program(2) !== TOKEN_PROGRAM_ID)
    throw new Error("The third instruction must be a token transfer.");
  const t = ixs[2];
  const data = t?.data;
  const acct = t?.accountIndices ?? [];
  if (!data || data.length !== 10 || data[0] !== TRANSFER_CHECKED || acct.length !== 4)
    throw new Error("The transfer must be a TransferChecked.");
  if (data[9] !== USDC_DECIMALS) throw new Error("Unexpected token decimals.");
  const mint = keys[acct[1] ?? -1];
  if (mint !== USDC_MINT) throw new Error("The payment must be in USDC.");
  const amount = new DataView(data.buffer, data.byteOffset + 1, 8).getBigUint64(0, true);
  const feePayer = keys[0];
  const owner = keys[acct[3] ?? -1];
  const destination = keys[acct[2] ?? -1];
  if (!feePayer || !owner || !destination) throw new Error("Malformed transaction.");
  if (owner === feePayer) throw new Error("The facilitator must pay the fee, not the user.");
  const sig = tx.signatures[owner as Address];
  return {
    feePayer,
    owner,
    destination,
    mint,
    amount,
    ownerSigned: sig != null && sig.some((b) => b !== 0),
  };
}
