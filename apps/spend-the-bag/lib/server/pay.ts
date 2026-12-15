import "server-only";
import {
  associatedTokenAddress,
  CallLog,
  type CallLogEntry,
  type Figure,
  figure,
  rpc,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  type UnsignedTx,
  USDC_MINT,
  WRAPPED_SOL_MINT,
} from "@long-tail/core";
import { buildSwapTx, jupiterOptionsFromEnv, jupiterQuote } from "@long-tail/core/server";
import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import { type FeeView, feeView, publicKeyOrNull, quoteFee } from "../fees";
import { MAX_LEGS, MAX_ORDER_USDC } from "../limits";
import { base58 } from "../payflow";
import { catalogFromEnv } from "./catalog-live";
import {
  CryptorefillsMcpClient,
  type McpOrderBody,
  type OrderStatus,
  usdcUnits,
} from "./cryptorefills-mcp";
import { buildGiftReceipt, compile, liveFeeConfig, usdcBalance } from "./give";
import { DEFAULT_RPC_URL } from "./holdings";
import { SLIPPAGE_BPS } from "./plan";

/**
 * The payment flow (spec 001 US3): the server prepares every transaction and the user's wallet
 * signs it. Two signatures: the swaps to USDC, then the USDC payment to the order Cryptorefills
 * created (via its public MCP server). No key is held here (constitution III).
 */

export class PayError extends Error {}

type Env = Record<string, string | undefined>;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
/**
 * The provider's order may ask more than the plan the user accepted; above this we stop and re-plan
 * (spec 001 edge case: "abort if above plan by more than 2%").
 */
export const QUOTE_DRIFT = 1.02;

const rpcOpts = (env: Env, f?: typeof fetch, log?: CallLog) => ({
  rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC_URL,
  ...(f ? { fetch: f } : {}),
  ...(log ? { log } : {}),
});

export interface SwapLeg {
  mint: string;
  rawAmount: string;
  /** Output mint; defaults to USDC. Only wrapped SOL is allowed besides USDC. */
  outputMint?: string;
  /** ExactIn (default): `rawAmount` of `mint` in. ExactOut: `outAmount` of `outputMint` out. */
  mode?: "ExactIn" | "ExactOut";
  /** ExactOut only: base units of `outputMint` to receive. */
  outAmount?: string;
}

/** Fresh quotes and unsigned swap transactions, one per leg. */
export async function buildSwaps(
  owner: string,
  legs: SwapLeg[],
  env: Env = process.env,
  f?: typeof fetch,
): Promise<{ txs: UnsignedTx[]; callLog: CallLogEntry[] }> {
  if (!BASE58.test(owner)) throw new PayError("That is not a Solana address.");
  if (legs.length === 0 || legs.length > MAX_LEGS) throw new PayError("Nothing to sell.");
  const log = new CallLog();
  const jup = jupiterOptionsFromEnv(env, { log, ...(f ? { fetch: f } : {}) });
  const txs: UnsignedTx[] = [];
  for (const leg of legs) {
    const outputMint = leg.outputMint ?? USDC_MINT;
    const mode = leg.mode ?? "ExactIn";
    if (
      !BASE58.test(leg.mint) ||
      !/^\d{1,30}$/.test(leg.rawAmount) ||
      (outputMint !== USDC_MINT && outputMint !== WRAPPED_SOL_MINT) ||
      leg.mint === outputMint ||
      (mode === "ExactOut" && !/^\d{1,30}$/.test(leg.outAmount ?? ""))
    )
      throw new PayError("Bad sale leg.");
    const quote = await jupiterQuote(
      {
        inputMint: leg.mint,
        outputMint,
        amount: mode === "ExactOut" ? (leg.outAmount as string) : leg.rawAmount,
        mode,
        slippageBps: SLIPPAGE_BPS,
      },
      jup,
    );
    txs.push(await buildSwapTx(quote, owner, jup, outputMint === WRAPPED_SOL_MINT));
  }
  return { txs, callLog: log.toJSON() };
}

/** Relays signed transactions through our RPC, so the RPC URL never reaches the browser. */
export async function submitSigned(
  signed: string[],
  env: Env = process.env,
  f?: typeof fetch,
): Promise<string[]> {
  if (signed.length === 0 || signed.length > MAX_LEGS + 1) throw new PayError("Nothing to send.");
  const sigs: string[] = [];
  for (const tx of signed) {
    if (!/^[A-Za-z0-9+/=]{100,2000}$/.test(tx)) throw new PayError("Bad transaction.");
    const { result } = await rpc<string>(
      "sendTransaction",
      [tx, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }],
      rpcOpts(env, f),
    );
    sigs.push(result);
  }
  return sigs;
}

export type TxState = "pending" | "confirmed" | "failed";

export async function txStatuses(
  sigs: string[],
  env: Env = process.env,
  f?: typeof fetch,
): Promise<TxState[]> {
  if (
    sigs.length === 0 ||
    sigs.length > MAX_LEGS + 1 ||
    !sigs.every((s) => /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s))
  )
    throw new PayError("Bad signatures.");
  const { result } = await rpc<{
    value: ({ err: unknown; confirmationStatus?: string } | null)[];
  }>("getSignatureStatuses", [sigs, { searchTransactionHistory: false }], rpcOpts(env, f));
  return result.value.map((s) => {
    if (!s) return "pending";
    if (s.err) return "failed";
    return s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"
      ? "confirmed"
      : "pending";
  });
}

/** Lamports the payment and its receipt need for network fees, with headroom. */
const SOL_FEES_LAMPORTS = 20_000;
/** Rent for a new USDC token account, paid when the provider's address has none yet. */
const ATA_RENT_LAMPORTS = 2_039_280;
const CU_LIMIT = 100_000;
const CU_PRICE_MICRO_LAMPORTS = 1_000;
const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
const TRANSFER_CHECKED = 12;
const USDC_DECIMALS = 6;
const PAYMENT = {
  type: "via",
  payment_via: "USER_WALLET",
  coin: "USDC",
  network: "Solana",
} as const;

export interface OrderQuote {
  /** Unsigned USDC payment; the user's wallet signs it and pays the network fee. */
  tx: UnsignedTx;
  orderId: string;
  /**
   * The buyer's own order token, needed to look the order up. Returned only once by the provider;
   * fine for the buyer's browser to hold, never logged.
   */
  orderToken: string;
  /** The exact USDC the created order asks for (Cryptorefills `createOrder`). */
  amountUsdc: Figure<number>;
  /** Service fee on top of the card price; shown before the wallet opens. */
  fee: FeeView;
  /**
   * Unsigned fee and receipt transaction (lib/server/give.ts), signed with the payment and sent
   * only once the payment confirmed. Null when there is no fee and no reference key.
   */
  receipt: UnsignedTx | null;
  /** The provider's payment address for this order. */
  payTo: string;
  /** True when the payment also opens the provider's USDC account (about 0.002 SOL rent). */
  opensAccount: boolean;
  description: string;
  callLog: CallLogEntry[];
}

const lamportsToSol = (l: number) => (l / 1e9).toFixed(l < 1e7 ? 5 : 3);

async function solBalance(owner: string, env: Env, f: typeof fetch | undefined, log: CallLog) {
  const { result } = await rpc<{ value: number }>(
    "getBalance",
    [owner, { commitment: "confirmed" }],
    rpcOpts(env, f, log),
    { account: owner },
  );
  return result.value;
}

function needSol(held: number, need: number) {
  if (held < need)
    throw new PayError(
      `Your wallet pays the Solana network fee for this payment and needs about ${lamportsToSol(need)} SOL; it holds ${lamportsToSol(held)}. Add a little SOL, then try again.`,
    );
}

/**
 * Where the USDC goes. If the provider's address is itself a USDC token account, straight to it;
 * otherwise to that owner's USDC account, created (idempotently) in the same transaction if missing.
 */
async function destination(
  walletAddress: string,
  env: Env,
  f: typeof fetch | undefined,
  log: CallLog,
): Promise<{ account: string; create: boolean }> {
  const { result } = await rpc<{
    value: { owner?: string; data?: unknown } | null;
  }>(
    "getAccountInfo",
    [walletAddress, { encoding: "jsonParsed", commitment: "confirmed" }],
    rpcOpts(env, f, log),
    { account: walletAddress },
  );
  const v = result.value;
  if (v?.owner === TOKEN_PROGRAM_ID) {
    const parsed = (v.data as { parsed?: { type?: string; info?: { mint?: string } } } | undefined)
      ?.parsed;
    if (parsed?.type === "account" && parsed.info?.mint === USDC_MINT)
      return { account: walletAddress, create: false };
    throw new PayError("The order's payment address is not a USDC account. Nothing was paid.");
  }
  if (v?.owner === TOKEN_2022_PROGRAM_ID)
    throw new PayError("The order's payment address is not a USDC account. Nothing was paid.");
  const ata = await associatedTokenAddress(walletAddress, USDC_MINT);
  const { result: acct } = await rpc<{ value: unknown }>(
    "getAccountInfo",
    [ata, { encoding: "base64", commitment: "confirmed" }],
    rpcOpts(env, f, log),
    { account: ata },
  );
  return { account: ata, create: acct.value === null };
}

/** Compute budget, the optional account creation, then one USDC TransferChecked. */
async function paymentIxs(
  owner: string,
  walletAddress: string,
  dest: { account: string; create: boolean },
  amount: bigint,
): Promise<TransactionInstruction[]> {
  const ownerKey = new PublicKey(owner);
  const mint = new PublicKey(USDC_MINT);
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: CU_PRICE_MICRO_LAMPORTS }),
  ];
  if (dest.create)
    ixs.push(
      new TransactionInstruction({
        programId: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID),
        keys: [
          { pubkey: ownerKey, isSigner: true, isWritable: true },
          { pubkey: new PublicKey(dest.account), isSigner: false, isWritable: true },
          { pubkey: new PublicKey(walletAddress), isSigner: false, isWritable: false },
          { pubkey: mint, isSigner: false, isWritable: false },
          { pubkey: new PublicKey(SYSTEM_PROGRAM_ID), isSigner: false, isWritable: false },
          { pubkey: new PublicKey(TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
        ],
        // CreateIdempotent: succeeds whether or not the account appeared meanwhile.
        data: Buffer.from([1]),
      }),
    );
  const data = Buffer.alloc(10);
  data[0] = TRANSFER_CHECKED;
  data.writeBigUInt64LE(amount, 1);
  data[9] = USDC_DECIMALS;
  ixs.push(
    new TransactionInstruction({
      programId: new PublicKey(TOKEN_PROGRAM_ID),
      keys: [
        {
          pubkey: new PublicKey(await associatedTokenAddress(owner, USDC_MINT)),
          isSigner: false,
          isWritable: true,
        },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: new PublicKey(dest.account), isSigner: false, isWritable: true },
        { pubkey: ownerKey, isSigner: true, isWritable: false },
      ],
      data,
    }),
  );
  return ixs;
}

const usdcText = (units: bigint) => (Number(units) / 1e6).toFixed(2);

/**
 * Checks the order with the provider, creates it, and builds the unsigned USDC payment to the
 * order's address. Call only after the swaps confirmed. The provider's amount is held to the plan
 * the user accepted (within 2%) both before and after the order is created.
 */
export async function quoteOrder(
  args: {
    owner: string;
    country: string;
    productId: string;
    value: number;
    email: string;
    /** USDC price of the plan the user accepted; the provider's amount is held to it. */
    planUsdc: number;
  },
  env: Env = process.env,
  f?: typeof fetch,
): Promise<OrderQuote> {
  if (!BASE58.test(args.owner) || !publicKeyOrNull(args.owner))
    throw new PayError("That is not a Solana address.");
  if (!EMAIL.test(args.email)) throw new PayError("Enter the email the card should go to.");
  if (!Number.isFinite(args.planUsdc) || args.planUsdc <= 0 || args.planUsdc > MAX_ORDER_USDC)
    throw new PayError("Plan again before paying.");
  const catalog = catalogFromEnv(env, f ? { fetch: f } : {}, args.productId);
  if (!catalog.live) throw new PayError("Payments need the live card catalog.");
  const log = new CallLog();
  const product = await catalog.get(args.country, args.productId, log);
  const option = product?.options.find((o) => o.value === args.value);
  if (!product || !option?.providerId || (!option.sendValue && !option.denomination))
    throw new PayError("That product can't be ordered right now.");

  const body: McpOrderBody = {
    payment: PAYMENT,
    deliveries: [
      {
        ...(option.sendValue
          ? { denomination: "range", product_value: String(option.value) }
          : { denomination: option.denomination as string }),
        brand_name: product.brand,
        beneficiary_account: args.email,
        country_code: args.country.toUpperCase(),
      },
    ],
  };
  const client = new CryptorefillsMcpClient({ log, ...(f ? { fetch: f } : {}) });
  const cap = BigInt(Math.floor(args.planUsdc * QUOTE_DRIFT * 1e6));
  const drift = (units: bigint) =>
    new PayError(
      `The merchant now asks ${usdcText(units)} USDC, more than 2% above the ${args.planUsdc.toFixed(2)} in your plan. Plan again.`,
    );
  const overCap = () =>
    new PayError(`Orders above ${MAX_ORDER_USDC} USDC are blocked in this app.`);

  const { result: check } = await client.validate(body);
  if (Array.isArray(check.problems) && check.problems.length > 0) {
    const what = check.problems
      .map((p) => (p && typeof p === "object" ? (p as { problem?: unknown }).problem : p))
      .filter((p) => typeof p === "string")
      .join(", ");
    throw new PayError(
      `The card provider can't take this order right now${what ? ` (${what})` : ""}. Nothing was ordered; plan again.`,
    );
  }
  const quoted = usdcUnits(check.coin_amount);
  if (!quoted || quoted <= 0n || (check.coin !== undefined && check.coin !== "USDC"))
    throw new PayError("The card provider gave no USDC price for this order.");
  if (quoted > cap) throw drift(quoted);
  if (quoted > BigInt(MAX_ORDER_USDC * 1_000_000)) throw overCap();
  const feeCfg = await liveFeeConfig(env, f, log);
  // Fresh balances: after the swaps, the USDC (and a little SOL for the network fee) must be in
  // the wallet before an order is created.
  const checkUsdc = async (amount: bigint) => {
    const fee = quoteFee(feeCfg, "gift", amount);
    const held = await usdcBalance(args.owner, env, f, log);
    if (held < amount + fee.fee)
      throw new PayError(
        `Your wallet holds ${(Math.floor(Number(held) / 1e4) / 100).toFixed(2)} USDC; the card needs ${usdcText(amount)}${fee.fee > 0n ? ` plus a ${usdcText(fee.fee)} service fee` : ""}. Plan again.`,
      );
    return fee;
  };
  await checkUsdc(quoted);
  needSol(await solBalance(args.owner, env, f, log), SOL_FEES_LAMPORTS);

  // From here a real order exists. An unpaid one simply expires at the provider.
  const { order } = await client.create({
    ...body,
    user: { email: args.email },
    lang: "en",
    refund_wallet_address: args.owner,
  });
  const amount = usdcUnits(order.coinAmount);
  if (!amount || amount <= 0n) throw new PayError("The order has no USDC amount. Not paying.");
  if (amount > cap) throw drift(amount);
  if (amount > BigInt(MAX_ORDER_USDC * 1_000_000)) throw overCap();
  if (order.walletAddress === args.owner || !publicKeyOrNull(order.walletAddress))
    throw new PayError("The order's payment address is not usable. Nothing was paid.");
  const fee = amount === quoted ? quoteFee(feeCfg, "gift", amount) : await checkUsdc(amount);
  const dest = await destination(order.walletAddress, env, f, log);
  if (dest.create)
    needSol(await solBalance(args.owner, env, f, log), SOL_FEES_LAMPORTS + ATA_RENT_LAMPORTS);

  const { base64, expiresAt } = await compile(
    args.owner,
    await paymentIxs(args.owner, order.walletAddress, dest, amount),
    env,
    f,
    log,
  );
  const created = log
    .toJSON()
    .filter((e) => e.source === "cryptorefills" && e.endpoint === "mcp:createOrder")
    .at(-1);
  if (!created) throw new PayError("The order was not recorded.");
  const receipt = await buildGiftReceipt(
    {
      owner: args.owner,
      paymentTx: base64,
      amount,
      fee,
      order: { orderId: order.orderId, orderToken: order.orderToken },
    },
    env,
    f,
    log,
  );
  const deadline = Math.min(Date.parse(expiresAt), order.expiresAt ?? Number.POSITIVE_INFINITY);
  const description = `${product.brand} ${option.denomination ?? `${option.value} ${product.currency}`}`;
  return {
    tx: {
      base64,
      summary:
        `Pay ${usdcText(amount)} USDC from ${args.owner} to the card provider's payment address ${order.walletAddress} for ${description} (order ${order.orderId})` +
        (dest.create ? ", opening its USDC account (about 0.002 SOL rent)" : "") +
        ". Your wallet pays the Solana network fee.",
      expiresAt: new Date(deadline).toISOString(),
    },
    orderId: order.orderId,
    orderToken: order.orderToken,
    amountUsdc: figure(Number(amount) / 1e6, "USDC", [CallLog.ref(created)]),
    fee: feeView(fee),
    receipt,
    payTo: order.walletAddress,
    opensAccount: dest.create,
    description,
    callLog: log.toJSON(),
  };
}

export interface PaymentCheck {
  amount: bigint;
  /** The token account the USDC goes to. */
  destination: string;
  /** The owner's signature, base58: the transaction id. Null when unsigned. */
  signature: string | null;
}

/**
 * Decodes a payment and checks it is the shape `quoteOrder` builds: paid for and signed by
 * `owner`, compute budget, at most one idempotent USDC account creation, and exactly one USDC
 * TransferChecked from `owner`. Throws on anything else.
 */
export function inspectPayment(base64: string, owner: string): PaymentCheck {
  let tx: VersionedTransaction;
  try {
    if (!/^[A-Za-z0-9+/=]{100,2000}$/.test(base64)) throw new Error("shape");
    tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  } catch {
    throw new PayError("Bad payment transaction.");
  }
  const msg = tx.message;
  if (msg.addressTableLookups.length > 0) throw new PayError("Bad payment transaction.");
  const keys = msg.staticAccountKeys.map((k) => k.toBase58());
  if (keys[0] !== owner) throw new PayError("The payment is not from your wallet.");
  let transfer: { amount: bigint; destination: string } | null = null;
  let creates = 0;
  for (const ix of msg.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    const acct = (i: number) => keys[ix.accountKeyIndexes[i] ?? -1];
    if (program === COMPUTE_BUDGET_PROGRAM_ID) continue;
    if (program === ASSOCIATED_TOKEN_PROGRAM_ID && ix.data.length === 1 && ix.data[0] === 1) {
      creates++;
      continue;
    }
    if (
      program === TOKEN_PROGRAM_ID &&
      !transfer &&
      ix.data.length === 10 &&
      ix.data[0] === TRANSFER_CHECKED &&
      ix.data[9] === USDC_DECIMALS &&
      acct(1) === USDC_MINT &&
      acct(3) === owner &&
      acct(2)
    ) {
      transfer = {
        amount: Buffer.from(ix.data).readBigUInt64LE(1),
        destination: acct(2) as string,
      };
      continue;
    }
    throw new PayError("The payment holds an unexpected instruction. Nothing was sent.");
  }
  if (!transfer || creates > 1) throw new PayError("Bad payment transaction.");
  const sig = tx.signatures[0];
  return {
    ...transfer,
    signature: sig?.some((b) => b !== 0) ? base58(sig) : null,
  };
}

/**
 * Sends the wallet-signed payment through our RPC. The user's own signature is the transaction id,
 * so its outcome is read by that signature (`paymentOutcome`); the same bytes land at most once.
 */
export async function payOrder(
  args: { owner: string; signedTx: string },
  env: Env = process.env,
  f?: typeof fetch,
): Promise<{ signature: string }> {
  if (!BASE58.test(args.owner)) throw new PayError("That is not a Solana address.");
  const check = inspectPayment(args.signedTx, args.owner);
  if (!check.signature) throw new PayError("The wallet did not sign the payment.");
  if (check.amount <= 0n || check.amount > BigInt(MAX_ORDER_USDC * 1_000_000))
    throw new PayError(`Orders above ${MAX_ORDER_USDC} USDC are blocked in this app.`);
  await rpc<string>(
    "sendTransaction",
    [args.signedTx, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }],
    rpcOpts(env, f),
  );
  return { signature: check.signature };
}

/** Order state and, once delivered, the card. `orderToken` is the buyer's own; never logged. */
export async function orderStatus(
  orderId: string,
  orderToken: string,
  f?: typeof fetch,
): Promise<OrderStatus> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(orderId)) throw new PayError("Bad order id.");
  if (!/^[A-Za-z0-9._~+/=-]{8,512}$/.test(orderToken)) throw new PayError("Bad order token.");
  return new CryptorefillsMcpClient(f ? { fetch: f } : {}).status(orderId, orderToken);
}

export type PaymentOutcome =
  | { state: "paid"; signature: string }
  | { state: "not_paid"; signature?: string }
  | { state: "unknown" };

/**
 * Settles what happened to a wallet-signed payment whose answer was lost. The user's signature is
 * the transaction id, so its status is read directly: confirmed is paid; failed, or expired with
 * nothing landed, is not paid (and can never land); anything else is unknown.
 */
export async function paymentOutcome(
  args: { owner: string; signedTx: string },
  env: Env = process.env,
  f?: typeof fetch,
): Promise<PaymentOutcome> {
  if (!BASE58.test(args.owner)) throw new PayError("That is not a Solana address.");
  const check = inspectPayment(args.signedTx, args.owner);
  if (!check.signature) throw new PayError("The wallet did not sign the payment.");
  const [state] = await swapOutcomes([args.signedTx], env, f);
  if (state === "confirmed") return { state: "paid", signature: check.signature };
  if (state === "failed") return { state: "not_paid", signature: check.signature };
  if (state === "expired") return { state: "not_paid" };
  return { state: "unknown" };
}

export type SwapOutcome = "confirmed" | "failed" | "pending" | "expired";

/**
 * Where each wallet-signed swap stands, by its own signature. "expired" (blockhash no longer
 * valid and nothing landed) is the only state in which a swap may be signed again; validity is
 * read before the statuses so a last-moment landing can't slip between them.
 */
export async function swapOutcomes(
  signed: string[],
  env: Env = process.env,
  f?: typeof fetch,
): Promise<SwapOutcome[]> {
  if (signed.length === 0 || signed.length > MAX_LEGS) throw new PayError("Nothing to check.");
  const txs = signed.map((b64) => {
    try {
      if (!/^[A-Za-z0-9+/=]{100,2000}$/.test(b64)) throw new Error("shape");
      const tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
      const sig = tx.signatures[0];
      if (!sig || sig.every((b) => b === 0)) throw new Error("unsigned");
      return { signature: base58(sig), blockhash: tx.message.recentBlockhash };
    } catch {
      throw new PayError("Bad transaction.");
    }
  });
  const opts = rpcOpts(env, f);
  const valid = new Map<string, boolean>();
  for (const { blockhash } of txs) {
    if (valid.has(blockhash)) continue;
    const { result } = await rpc<{ value: boolean }>(
      "isBlockhashValid",
      [blockhash, { commitment: "confirmed" }],
      opts,
    );
    valid.set(blockhash, result.value);
  }
  const { result } = await rpc<{
    value: ({ err: unknown; confirmationStatus?: string } | null)[];
  }>(
    "getSignatureStatuses",
    [txs.map((t) => t.signature), { searchTransactionHistory: true }],
    opts,
  );
  return txs.map((t, i) => {
    const s = result.value[i];
    if (!s) return valid.get(t.blockhash) ? "pending" : "expired";
    if (s.err) return "failed";
    return s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"
      ? "confirmed"
      : "pending";
  });
}
