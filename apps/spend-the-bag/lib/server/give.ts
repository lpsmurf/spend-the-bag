import "server-only";
import {
  associatedTokenAddress,
  CallLog,
  type CallLogEntry,
  isFigure,
  MEMO_PROGRAM_ID,
  rpc,
  TOKEN_PROGRAM_ID,
  type UnsignedTx,
  USDC_MINT,
  WRAPPED_SOL_MINT,
} from "@long-tail/core";
import { CoinGeckoClient, getTokenPrices } from "@long-tail/core/server";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { type Charity, charityById, MAX_GIVE_USDC, MIN_GIVE_USDC } from "../charities";
import {
  donationSplit,
  type FeeConfig,
  type FeeView,
  feeConfigFromEnv,
  feeView,
  publicKeyOrNull,
} from "../fees";
import { giftMemo, giftMemo2, giveMemo, MAX_GIFT_MEMO, messageHash } from "../ledger";
import { giftReceiptKey, sealOrderToken } from "./gift-seal";
import { DEFAULT_RPC_URL } from "./holdings";

/**
 * Donations and gift card receipts (Give, service fee, DUST points). The server builds unsigned
 * transactions; the user's wallet signs them. No key is held here (constitution III).
 *
 * Both carry the app's reference key (`APP_REFERENCE`, a public key only) as a read-only account
 * on their first instruction, and a memo, so lib/ledger.ts can rebuild points from chain.
 */

type Env = Record<string, string | undefined>;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const USDC_DECIMALS = 6;

export class GiveError extends Error {}

const rpcOpts = (env: Env, f?: typeof fetch, log?: CallLog) => ({
  rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC_URL,
  ...(f ? { fetch: f } : {}),
  ...(log ? { log } : {}),
});

/** The app's reference key, or null when `APP_REFERENCE` is unset or not a public key. */
export const referenceFromEnv = (env: Env) => publicKeyOrNull(env.APP_REFERENCE);

/** SPL TransferChecked of USDC from `owner`'s account to `to`'s, signed by `owner`. */
async function usdcTransfer(owner: string, to: string, amount: bigint, extra: string[] = []) {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(amount, 1);
  data[9] = USDC_DECIMALS;
  return new TransactionInstruction({
    programId: new PublicKey(TOKEN_PROGRAM_ID),
    keys: [
      {
        pubkey: new PublicKey(await associatedTokenAddress(owner, USDC_MINT)),
        isSigner: false,
        isWritable: true,
      },
      { pubkey: new PublicKey(USDC_MINT), isSigner: false, isWritable: false },
      {
        pubkey: new PublicKey(await associatedTokenAddress(to, USDC_MINT)),
        isSigner: false,
        isWritable: true,
      },
      { pubkey: new PublicKey(owner), isSigner: true, isWritable: false },
      // Solana Pay reference: read-only, not a signer; the token program ignores it.
      ...extra.map((k) => ({ pubkey: new PublicKey(k), isSigner: false, isWritable: false })),
    ],
    data,
  });
}

const memoIx = (owner: string, text: string) =>
  new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys: [{ pubkey: new PublicKey(owner), isSigner: true, isWritable: false }],
    data: Buffer.from(text, "utf8"),
  });

/** A zero-lamport transfer to self: a place to attach the reference when nothing else moves. */
const referenceIx = (owner: string, reference: string) => {
  const ix = SystemProgram.transfer({
    fromPubkey: new PublicKey(owner),
    toPubkey: new PublicKey(owner),
    lamports: 0,
  });
  ix.keys.push({ pubkey: new PublicKey(reference), isSigner: false, isWritable: false });
  return ix;
};

export async function compile(
  owner: string,
  ixs: TransactionInstruction[],
  env: Env,
  f: typeof fetch | undefined,
  log: CallLog,
): Promise<{ base64: string; expiresAt: string }> {
  const { result } = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
    "getLatestBlockhash",
    [{ commitment: "finalized" }],
    rpcOpts(env, f, log),
  );
  const message = new TransactionMessage({
    payerKey: new PublicKey(owner),
    recentBlockhash: result.value.blockhash,
    instructions: ixs,
  }).compileToV0Message();
  return {
    base64: Buffer.from(new VersionedTransaction(message).serialize()).toString("base64"),
    // A finalized blockhash stays valid for about 60-90 s.
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

async function accountExists(addr: string, env: Env, f?: typeof fetch, log?: CallLog) {
  const { result } = await rpc<{ value: unknown }>(
    "getAccountInfo",
    [addr, { encoding: "base64", commitment: "confirmed" }],
    rpcOpts(env, f, log),
    { account: addr },
  );
  return result.value !== null;
}

/** USDC base units in `owner`'s USDC account; 0 when the account does not exist. */
export async function usdcBalance(owner: string, env: Env, f?: typeof fetch, log?: CallLog) {
  const ata = await associatedTokenAddress(owner, USDC_MINT);
  try {
    const { result } = await rpc<{ value: { amount: string } }>(
      "getTokenAccountBalance",
      [ata, { commitment: "confirmed" }],
      rpcOpts(env, f, log),
      { account: ata },
    );
    return BigInt(result.value.amount);
  } catch (err) {
    // No USDC account yet means no USDC; any other failure must not pass as a balance.
    if (err instanceof Error && /could not find account/i.test(err.message)) return 0n;
    throw err;
  }
}

/**
 * The fee config, with the fee dropped when the fee wallet has no USDC account (a transfer to it
 * would fail, and creating it would cost the user rent).
 */
export async function liveFeeConfig(env: Env, f?: typeof fetch, log?: CallLog): Promise<FeeConfig> {
  const cfg = feeConfigFromEnv(env);
  if (!cfg.wallet) return cfg;
  const ata = await associatedTokenAddress(cfg.wallet, USDC_MINT);
  return (await accountExists(ata, env, f, log)) ? cfg : { ...cfg, wallet: null };
}

export interface GiveQuote {
  tx: UnsignedTx;
  charity: Charity;
  /** USDC the user chose: what the gift is worth. */
  amountUsdc: number;
  /** What the charity receives: USDC, or SOL lamports for SOL-only charities. */
  asset: "USDC" | "SOL";
  /** Lamports sent to the charity, for SOL donations. */
  solLamports?: string;
  fee: FeeView;
  /** Amount plus fee: what leaves the wallet, in USDC terms. */
  totalUsdc: number;
  memo: string;
  callLog: CallLogEntry[];
}

/** Whole cents from 1 to 50 USDC, as base units. */
export function giveAmount(amountUsdc: unknown): bigint {
  if (
    typeof amountUsdc !== "number" ||
    !Number.isFinite(amountUsdc) ||
    amountUsdc < MIN_GIVE_USDC ||
    amountUsdc > MAX_GIVE_USDC ||
    Math.abs(amountUsdc * 100 - Math.round(amountUsdc * 100)) > 1e-6
  )
    throw new GiveError(
      `Choose an amount from ${MIN_GIVE_USDC} to ${MAX_GIVE_USDC} USDC, in whole cents.`,
    );
  return BigInt(Math.round(amountUsdc * 100)) * 10_000n;
}

/**
 * The unsigned donation: the chosen amount to the charity (carrying the reference), the fee on
 * top to the fee wallet (if any), and the memo. The user's wallet pays the network fee.
 */
export async function quoteGive(
  args: { owner: string; charityId: string; amountUsdc: unknown },
  env: Env = process.env,
  f?: typeof fetch,
): Promise<GiveQuote> {
  if (!BASE58.test(args.owner) || !publicKeyOrNull(args.owner))
    throw new GiveError("That is not a Solana address.");
  // Only a registry entry can receive: the id picks it, nothing else is accepted.
  const charity = charityById(args.charityId);
  const solGive =
    charity !== undefined && !charity.accepts.includes("USDC") && charity.accepts.includes("SOL");
  if (!charity || (!charity.accepts.includes("USDC") && !solGive))
    throw new GiveError("Pick a charity from the list.");
  if (charity.wallet === args.owner) throw new GiveError("That is the charity's own wallet.");
  const amount = giveAmount(args.amountUsdc);
  if (solGive) return quoteGiveSol(args.owner, charity, amount, env, f);
  const log = new CallLog();
  const cfg = await liveFeeConfig(env, f, log);
  const split = donationSplit(cfg, amount);
  const charityAta = await associatedTokenAddress(charity.wallet, USDC_MINT);
  if (!(await accountExists(charityAta, env, f, log)))
    throw new GiveError("The charity's wallet has no USDC account yet, so nothing can be sent.");
  const held = await usdcBalance(args.owner, env, f, log);
  if (held < split.total)
    throw new GiveError(
      `Your wallet holds ${(Math.floor(Number(held) / 1e4) / 100).toFixed(2)} USDC; this gift needs ${(Number(split.total) / 1e6).toFixed(2)}. Plan again.`,
    );
  const reference = referenceFromEnv(env);
  const memo = giveMemo(charity.id, split.charity);
  const ixs = [
    await usdcTransfer(args.owner, charity.wallet, split.charity, reference ? [reference] : []),
  ];
  if (split.fee > 0n && split.feeWallet)
    ixs.push(await usdcTransfer(args.owner, split.feeWallet, split.fee));
  ixs.push(memoIx(args.owner, memo));
  const { base64, expiresAt } = await compile(args.owner, ixs, env, f, log);
  const amt = (Number(split.charity) / 1e6).toFixed(2);
  const fee = feeView({ bps: split.bps, fee: split.fee, wallet: split.feeWallet });
  return {
    tx: {
      base64,
      summary:
        `Send ${amt} USDC to ${charity.name} (${charity.wallet})` +
        (split.fee > 0n
          ? ` and a ${fee.usdc.toFixed(2)} USDC service fee to ${split.feeWallet}`
          : "") +
        `, with the note "${memo}". Your wallet pays the network fee.`,
      expiresAt,
    },
    charity,
    amountUsdc: Number(split.charity) / 1e6,
    asset: "USDC",
    fee,
    totalUsdc: Number(split.total) / 1e6,
    memo,
    callLog: log.toJSON(),
  };
}

/** Lamports kept back so the wallet can still pay the network fee after the donation. */
const SOL_GIVE_RESERVE_LAMPORTS = 1_000_000n;

/** The wallet's native SOL balance in lamports. */
async function solBalance(owner: string, env: Env, f?: typeof fetch, log?: CallLog) {
  const { result } = await rpc<{ value: number }>(
    "getBalance",
    [owner, { commitment: "confirmed" }],
    rpcOpts(env, f, log),
    { account: owner },
  );
  return BigInt(result.value);
}

/**
 * The unsigned SOL donation for a charity that only publishes a Solana address: native SOL to
 * the charity, derived here from a fresh SOL price (the plan's swaps already put it in the
 * wallet), the fee in SOL on top, and the memo. The reference rides on the transfer so the ledger can see it. The fee
 * is paid in SOL, so no USDC account is needed anywhere in this payment.
 */
async function quoteGiveSol(
  owner: string,
  charity: Charity,
  amount: bigint,
  env: Env,
  f?: typeof fetch,
): Promise<GiveQuote> {
  const log = new CallLog();
  // The lamports are derived here from fresh SOL and USDC prices, never taken from the request:
  // a client cannot talk the quote into sending more SOL than the gift is worth, and the USDC
  // leg of the plan is priced the same way.
  const client = CoinGeckoClient.fromEnv(env, f ? { fetch: f } : {});
  const prices = await getTokenPrices(client, [WRAPPED_SOL_MINT, USDC_MINT]);
  const solUsd = prices.get(WRAPPED_SOL_MINT);
  const usdcUsd = prices.get(USDC_MINT);
  if (!solUsd || !isFigure(solUsd) || !usdcUsd || !isFigure(usdcUsd))
    throw new GiveError("No SOL price right now. Plan again in a minute.");
  const lamports = BigInt(
    Math.max(1, Math.floor(((Number(amount) / 1e6) * usdcUsd.value * 1e9) / solUsd.value)),
  );
  const held = await solBalance(owner, env, f, log);
  // The fee leaves as SOL too: its USDC value converted at the same fresh price.
  const cfg = feeConfigFromEnv(env);
  const split = donationSplit(cfg, amount);
  const feeLamports =
    split.fee > 0n
      ? BigInt(
          Math.max(1, Math.floor(((Number(split.fee) / 1e6) * usdcUsd.value * 1e9) / solUsd.value)),
        )
      : 0n;
  const needLamports = lamports + feeLamports + SOL_GIVE_RESERVE_LAMPORTS;
  if (held < needLamports)
    throw new GiveError(
      `Your wallet holds ${(Number(held) / 1e9).toFixed(4)} SOL; this gift needs ${(Number(lamports) / 1e9).toFixed(4)} plus fees. Plan again.`,
    );
  const reference = referenceFromEnv(env);
  const memo = giveMemo(charity.id, split.charity);
  const transfer = SystemProgram.transfer({
    fromPubkey: new PublicKey(owner),
    toPubkey: new PublicKey(charity.wallet),
    lamports: Number(lamports),
  });
  if (reference)
    transfer.keys.push({ pubkey: new PublicKey(reference), isSigner: false, isWritable: false });
  const ixs = [transfer];
  if (feeLamports > 0n && split.feeWallet)
    ixs.push(
      SystemProgram.transfer({
        fromPubkey: new PublicKey(owner),
        toPubkey: new PublicKey(split.feeWallet),
        lamports: Number(feeLamports),
      }),
    );
  ixs.push(memoIx(owner, memo));
  const { base64, expiresAt } = await compile(owner, ixs, env, f, log);
  const fee = {
    ...feeView({ bps: split.bps, fee: split.fee, wallet: split.feeWallet }),
    paidIn: "SOL" as const,
  };
  return {
    tx: {
      base64,
      summary:
        `Send ${(Number(lamports) / 1e9).toFixed(4)} SOL to ${charity.name} (${charity.wallet})` +
        (feeLamports > 0n
          ? ` and a ${(Number(feeLamports) / 1e9).toFixed(4)} SOL service fee to ${split.feeWallet}`
          : "") +
        `, with the note "${memo}". Your wallet pays the network fee.`,
      expiresAt,
    },
    charity,
    amountUsdc: Number(split.charity) / 1e6,
    asset: "SOL",
    solLamports: lamports.toString(),
    fee,
    totalUsdc: Number(split.total) / 1e6,
    memo,
    callLog: log.toJSON(),
  };
}

/**
 * The receipt that goes with a gift card payment: the service fee (if any) and a memo holding the
 * card price and a hash of the payment's message, with the reference attached. With a provider
 * order and `GIFT_RECEIPT_KEY` set, the memo also holds the order id and the order token sealed
 * for this wallet, order and payment (`gift2`), so DUST points can be confirmed with the provider;
 * if that memo would be too long, the plain one is used and the order earns no points. Signed
 * together with the payment, and sent only once the payment confirmed. Null when there is neither
 * a fee nor a reference, so nothing would be recorded.
 */
export async function buildGiftReceipt(
  args: {
    owner: string;
    /** The unsigned USDC payment (base64), whose message the memo hashes. */
    paymentTx: string;
    /** USDC base units the order asks for. */
    amount: bigint;
    fee: { fee: bigint; wallet: string | null };
    /** The provider order the payment pays. The token is sealed, never logged. */
    order?: { orderId: string; orderToken: string };
  },
  env: Env,
  f: typeof fetch | undefined,
  log: CallLog,
): Promise<UnsignedTx | null> {
  const reference = referenceFromEnv(env);
  const charge = args.fee.fee > 0n && args.fee.wallet ? args.fee.wallet : null;
  if (!charge && !reference) return null;
  const message = VersionedTransaction.deserialize(
    Buffer.from(args.paymentTx, "base64"),
  ).message.serialize();
  const paymentHash = await messageHash(message);
  const key =
    reference && args.order && /^[A-Za-z0-9_-]{1,80}$/.test(args.order.orderId)
      ? giftReceiptKey(env)
      : null;
  const sealed =
    key && args.order
      ? giftMemo2(
          args.amount,
          paymentHash,
          args.order.orderId,
          sealOrderToken(key, args.order.orderToken, {
            wallet: args.owner,
            orderId: args.order.orderId,
            paymentHash,
          }),
        )
      : null;
  const points = sealed !== null && Buffer.byteLength(sealed, "utf8") <= MAX_GIFT_MEMO;
  const memo = points ? (sealed as string) : giftMemo(args.amount, paymentHash);
  // The memo holds a sealed token: show it in the summary by its plain parts only.
  const shown = points ? `${memo.split(" ").slice(0, 5).join(" ")} <sealed order token>` : memo;
  const note = points
    ? " It records the order for DUST points."
    : sealed !== null
      ? " The order is too long to record for DUST points, so this purchase earns none."
      : "";
  const ixs = [
    charge
      ? await usdcTransfer(args.owner, charge, args.fee.fee, reference ? [reference] : [])
      : referenceIx(args.owner, reference as string),
    memoIx(args.owner, memo),
  ];
  const { base64, expiresAt } = await compile(args.owner, ixs, env, f, log);
  return {
    base64,
    summary: charge
      ? `Pay the ${(Number(args.fee.fee) / 1e6).toFixed(2)} USDC service fee to ${charge} and record the purchase ("${shown}"). Sent only after the merchant has your payment.${note}`
      : `Record the purchase on chain ("${shown}"). Moves no money; sent only after the merchant has your payment.${note}`,
    expiresAt,
  };
}
