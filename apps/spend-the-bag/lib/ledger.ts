/**
 * DUST points ledger, rebuilt from chain with no database. Every gift card receipt and every
 * donation the app prepares carries a fixed read-only "reference" key (Solana Pay pattern,
 * `APP_REFERENCE`) and a memo, so `getSignaturesForAddress(reference)` lists them all. Points are
 * computed from the USDC that moved on chain, never from anything the client claims.
 *
 * Points are for using Spend the Bag. They are not a token and carry no promise of value.
 *
 * No imports, so scripts/dust-airdrop.ts can load this under plain Node. The RPC call is passed in.
 */

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const MEMO_PREFIX = "spend-the-bag";

/** One point per whole US cent of USDC moved (10,000 base units), rounded down. */
export function pointsFor(usdcBase: bigint): number {
  return usdcBase > 0n ? Number(usdcBase / 10_000n) : 0;
}

/** Memo of a donation: charity id and the USD amount the charity receives. */
export const giveMemo = (charityId: string, usdcBase: bigint) =>
  `${MEMO_PREFIX} give: ${charityId} ${usd(usdcBase)}`;

/** Memo of a gift card receipt: the card price and a hash of the payment's message bytes. */
export const giftMemo = (usdcBase: bigint, paymentHash: string) =>
  `${MEMO_PREFIX} gift: ${usd(usdcBase)} ${paymentHash}`;

/**
 * Memo of a gift card receipt that can earn points: as `giftMemo`, plus the provider's order id and
 * the order token sealed for this wallet, order and payment (lib/server/gift-seal.ts), so the
 * server can confirm with the provider that the order was paid.
 */
export const giftMemo2 = (usdcBase: bigint, paymentHash: string, orderId: string, sealed: string) =>
  `${MEMO_PREFIX} gift2: ${usd(usdcBase)} ${paymentHash} ${orderId} ${sealed}`;

/** Longest receipt memo we build; Solana's memo program tops out around 566 bytes per transaction. */
export const MAX_GIFT_MEMO = 500;

const usd = (base: bigint) =>
  `${base / 1_000_000n}.${String((base % 1_000_000n) / 10_000n).padStart(2, "0")}`;

export type ParsedMemo =
  | { kind: "give"; charityId: string }
  | { kind: "gift"; paymentHash: string }
  | { kind: "gift2"; paymentHash: string; orderId: string; sealed: string }
  | null;

export function parseMemo(memo: string | undefined): ParsedMemo {
  if (!memo) return null;
  const give = /^spend-the-bag give: ([a-z0-9-]{1,64}) \d{1,9}\.\d{2}$/.exec(memo);
  if (give?.[1]) return { kind: "give", charityId: give[1] };
  const gift = /^spend-the-bag gift: \d{1,9}\.\d{2} ([0-9a-f]{32})$/.exec(memo);
  if (gift?.[1]) return { kind: "gift", paymentHash: gift[1] };
  const gift2 =
    /^spend-the-bag gift2: \d{1,9}\.\d{2} ([0-9a-f]{32}) ([A-Za-z0-9_-]{1,80}) ([A-Za-z0-9_-]{40,600})$/.exec(
      memo,
    );
  if (gift2?.[1] && gift2[2] && gift2[3])
    return { kind: "gift2", paymentHash: gift2[1], orderId: gift2[2], sealed: gift2[3] };
  return null;
}

/** First 16 bytes (hex) of SHA-256 over a transaction's message bytes. */
export async function messageHash(message: Uint8Array): Promise<string> {
  const d = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", message as Uint8Array<ArrayBuffer>),
  );
  return [...d.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The message bytes of a serialised (wire format) transaction. */
export function messageBytes(wire: Uint8Array): Uint8Array {
  let n = 0;
  let shift = 0;
  let i = 0;
  for (;;) {
    const b = wire[i++];
    if (b === undefined) throw new Error("Truncated transaction.");
    n |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return wire.slice(i + n * 64);
}

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export type Rpc = <T>(method: string, params: unknown[]) => Promise<T>;

export interface LedgerEntry {
  /** Signature of the transaction carrying the reference (donation, or gift card receipt). */
  signature: string;
  wallet: string;
  kind: "give" | "gift";
  /** USDC base units that moved: received by the charity, or paid for the card. */
  usdcBase: string;
  points: number;
  /** Unix seconds. */
  blockTime: number | null;
  charityId?: string;
  /** Gift cards: the merchant payment the receipt points at. */
  paymentSignature?: string;
  /** Gift cards bought through a provider order: its id, and the status call that confirmed it. */
  orderId?: string;
  orderSource?: OrderSource;
}

/** Where a verified order amount came from (the shape of a core `CallRef`). */
export interface OrderSource {
  callId: string;
  source: string;
  endpoint: string;
  asOf: string;
}

export interface Ledger {
  entries: LedgerEntry[];
  /** False when the page cap stopped the scan before the start of history (or `since`). */
  complete: boolean;
}

interface SigInfo {
  signature: string;
  err: unknown;
  blockTime?: number | null;
}

interface Balance {
  accountIndex?: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}

interface ParsedTx {
  blockTime: number | null;
  meta: {
    err: unknown;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: Balance[];
    postTokenBalances?: Balance[];
    loadedAddresses?: { writable?: string[]; readonly?: string[] };
  } | null;
  transaction: {
    message: {
      accountKeys: { pubkey: string; signer?: boolean }[];
      instructions: { program?: string; parsed?: unknown }[];
    };
  };
}

/** Net USDC change of `owner` in a transaction's metadata, base units. */
export function usdcDelta(meta: ParsedTx["meta"], owner: string): bigint {
  let d = 0n;
  for (const b of meta?.postTokenBalances ?? [])
    if (b.owner === owner && b.mint === USDC_MINT) d += BigInt(b.uiTokenAmount.amount);
  for (const b of meta?.preTokenBalances ?? [])
    if (b.owner === owner && b.mint === USDC_MINT) d -= BigInt(b.uiTokenAmount.amount);
  return d;
}

/** Net native SOL change of `owner` in a transaction's metadata, lamports. */
export function solDelta(
  meta: ParsedTx["meta"],
  owner: string,
  keys: { pubkey: string }[],
): bigint {
  const idx = keys.findIndex((k) => k.pubkey === owner);
  if (idx < 0 || !meta?.preBalances || !meta?.postBalances) return 0n;
  return BigInt(meta.postBalances[idx] ?? 0) - BigInt(meta.preBalances[idx] ?? 0);
}

export interface LedgerOptions {
  reference: string;
  /** Recipient wallets by charity id (lib/charities.ts). Donations to anything else score 0. */
  charities: readonly { id: string; wallet: string }[];
  rpc: Rpc;
  /** Unix seconds: ignore anything older. */
  since?: number;
  /** Only entries of this wallet (the scan still reads every referenced transaction). */
  wallet?: string;
  pageSize?: number;
  maxPages?: number;
  /** Per-signature results from earlier scans; a final transaction never changes. */
  cache?: Map<string, LedgerEntry | null>;
  /**
   * Authoritative merchant configuration (server-side, public keys only). A gift card payment
   * scores only when its USDC goes to one of `payTo` and its fee payer is one of `feePayers` (the
   * merchant's x402 facilitator). Missing or empty: no gift card scores at all.
   */
  merchant?: MerchantConfig;
  /**
   * Confirms a provider order behind a `gift2` receipt (injected by the server: it unseals the
   * order token and asks the provider). Returns the USDC the order asked for, or null when the
   * order is not a paid order of this wallet and payment. Throws when it can't tell yet (provider
   * unreachable, payment not seen yet): the receipt is then left unscored and uncached, and the
   * ledger is marked incomplete. Missing: no `gift2` receipt scores.
   */
  verifyGiftOrder?: (o: GiftOrderClaim) => Promise<GiftOrderCheck | null>;
  /**
   * USD price of one SOL, for donations paid in native SOL (SOL-only charities): a number priced
   * at scan time, or a function of the transaction's blockTime so each donation scores at its own
   * day's price. Missing or undefined: a SOL donation scores nothing this scan and stays unscored
   * rather than cached.
   */
  solUsd?: number | ((blockTime: number) => number | undefined | Promise<number | undefined>);
}

export interface GiftOrderClaim {
  wallet: string;
  orderId: string;
  sealed: string;
  /** The memo's hash of the payment message (part of what the seal is bound to). */
  paymentHash: string;
  paymentSignature: string;
  /** Owners and token accounts that received USDC in the payment, never the wallet itself. */
  destinations: string[];
  /** USDC base units that left the wallet in the payment. */
  paid: bigint;
}

export interface GiftOrderCheck {
  /** USDC base units the order asked for. */
  usdcBase: bigint;
  source?: OrderSource;
}

export interface MerchantConfig {
  payTo: readonly string[];
  feePayers: readonly string[];
}

/** Comma-separated public keys from configuration; anything that isn't base58 is dropped. */
export function merchantFromEnv(env: Record<string, string | undefined>): MerchantConfig {
  const list = (v: string | undefined) =>
    (v ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter((x) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x));
  return {
    payTo: list(env.GIFT_MERCHANT_PAY_TO),
    feePayers: list(env.GIFT_FACILITATOR_FEE_PAYERS),
  };
}

/** How far back from a receipt its gift card payment may be, seconds. */
const GIFT_WINDOW_S = 900;
const GIFT_LOOKBACK = 25;

/** Walks every transaction that carries the reference and scores the valid ones. */
export async function rebuildLedger(o: LedgerOptions): Promise<Ledger> {
  const pageSize = o.pageSize ?? 1000;
  const maxPages = o.maxPages ?? 20;
  const entries: LedgerEntry[] = [];
  const seenPayments = new Set<string>();
  const seenOrders = new Set<string>();
  let unverified = false;
  let before: string | undefined;
  let complete = false;
  const sigs: SigInfo[] = [];
  for (let page = 0; page < maxPages && !complete; page++) {
    const batch = await o.rpc<SigInfo[]>("getSignaturesForAddress", [
      o.reference,
      { limit: pageSize, commitment: "finalized", ...(before ? { before } : {}) },
    ]);
    for (const s of batch) {
      if (o.since !== undefined && typeof s.blockTime === "number" && s.blockTime < o.since) {
        complete = true;
        break;
      }
      sigs.push(s);
    }
    if (batch.length < pageSize) complete = true;
    before = batch.at(-1)?.signature;
  }
  // Oldest first, so a payment claimed by two receipts counts for the first one only.
  for (const s of sigs.reverse()) {
    if (s.err) continue;
    let e = o.cache?.get(s.signature);
    if (e === undefined) {
      const scored = await scoreTx(s.signature, o);
      if (scored === UNVERIFIED) {
        // Not known yet (provider unreachable or slow): try again on the next read.
        unverified = true;
        continue;
      }
      e = scored;
      o.cache?.set(s.signature, e);
    }
    if (!e) continue;
    if (e.paymentSignature) {
      if (seenPayments.has(e.paymentSignature)) continue;
      seenPayments.add(e.paymentSignature);
    }
    if (e.orderId) {
      if (seenOrders.has(e.orderId)) continue;
      seenOrders.add(e.orderId);
    }
    if (!o.wallet || e.wallet === o.wallet) entries.push(e);
  }
  return { entries, complete: complete && !unverified };
}

const UNVERIFIED = Symbol("unverified");

async function scoreTx(
  signature: string,
  o: LedgerOptions,
): Promise<LedgerEntry | null | typeof UNVERIFIED> {
  const tx = await o.rpc<ParsedTx | null>("getTransaction", [
    signature,
    { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "finalized" },
  ]);
  if (!tx || tx.meta?.err) return null;
  const keys = tx.transaction.message.accountKeys;
  const wallet = keys[0]?.pubkey;
  if (!wallet || keys[0]?.signer === false) return null;
  if (!keys.some((k) => k.pubkey === o.reference)) return null;
  const memos = tx.transaction.message.instructions.filter(
    (ix) => ix.program === "spl-memo" && typeof ix.parsed === "string",
  );
  if (memos.length !== 1) return null;
  const memo = parseMemo(memos[0]?.parsed as string);
  if (!memo) return null;
  const base = { signature, wallet, blockTime: tx.blockTime };
  if (memo.kind === "give") {
    const charity = o.charities.find((c) => c.id === memo.charityId);
    if (!charity || charity.wallet === wallet) return null;
    const got = usdcDelta(tx.meta, charity.wallet);
    if (got > 0n) {
      if (usdcDelta(tx.meta, wallet) >= 0n) return null;
      return {
        ...base,
        kind: "give",
        usdcBase: got.toString(),
        points: pointsFor(got),
        charityId: charity.id,
      };
    }
    // SOL-only charity: the donation is native SOL, scored at the SOL price of its own day.
    const gotSol = solDelta(tx.meta, charity.wallet, keys);
    if (gotSol <= 0n) return null;
    const solPx =
      typeof o.solUsd === "function"
        ? await o.solUsd(tx.blockTime ?? Math.floor(Date.now() / 1000))
        : o.solUsd;
    if (solPx === undefined) return UNVERIFIED;
    if (solDelta(tx.meta, wallet, keys) >= 0n) return null;
    const usdcBase = BigInt(Math.round((Number(gotSol) / 1e9) * solPx * 1e6));
    if (usdcBase <= 0n) return null;
    return {
      ...base,
      kind: "give",
      usdcBase: usdcBase.toString(),
      points: pointsFor(usdcBase),
      charityId: charity.id,
    };
  }
  if (memo.kind === "gift2") {
    if (!o.verifyGiftOrder) return null;
    const verify = o.verifyGiftOrder;
    const found = await findPayment(wallet, signature, tx.blockTime, memo.paymentHash, o.rpc);
    if (!found) return null;
    // The user's own wallet pays the provider's per-order address and the network fee.
    if (feePayerOf(found.msg) !== wallet) return null;
    const out = -usdcDelta(found.meta, wallet);
    if (out <= 0n) return null;
    let check: GiftOrderCheck | null;
    try {
      check = await verify({
        wallet,
        orderId: memo.orderId,
        sealed: memo.sealed,
        paymentHash: memo.paymentHash,
        paymentSignature: found.signature,
        destinations: usdcDestinations(found.msg, found.meta, wallet),
        paid: out,
      });
    } catch {
      return UNVERIFIED;
    }
    if (!check || check.usdcBase <= 0n) return null;
    // Bigints: Math.min does not apply.
    let paid = check.usdcBase;
    if (out < paid) paid = out;
    return {
      ...base,
      kind: "gift",
      usdcBase: paid.toString(),
      points: pointsFor(paid),
      paymentSignature: found.signature,
      orderId: memo.orderId,
      ...(check.source ? { orderSource: check.source } : {}),
    };
  }
  if (!o.merchant?.payTo.length || !o.merchant.feePayers.length) return null;
  const payment = await merchantPayment(
    wallet,
    signature,
    tx.blockTime,
    memo.paymentHash,
    o.rpc,
    o.merchant,
  );
  if (!payment) return null;
  return {
    ...base,
    kind: "gift",
    usdcBase: payment.paid.toString(),
    points: pointsFor(payment.paid),
    paymentSignature: payment.signature,
  };
}

/**
 * The payment a receipt points at: among the wallet's transactions just before the receipt, the
 * one whose message hashes to the memo's hash. It must have succeeded.
 */
async function findPayment(
  wallet: string,
  receipt: string,
  receiptTime: number | null,
  hash: string,
  rpc: Rpc,
): Promise<{ signature: string; msg: Uint8Array; meta: ParsedTx["meta"] } | null> {
  const recent = await rpc<SigInfo[]>("getSignaturesForAddress", [
    wallet,
    { limit: GIFT_LOOKBACK, before: receipt, commitment: "finalized" },
  ]);
  for (const s of recent) {
    if (s.err) continue;
    if (
      typeof receiptTime === "number" &&
      typeof s.blockTime === "number" &&
      s.blockTime < receiptTime - GIFT_WINDOW_S
    )
      break;
    const tx = await rpc<{
      transaction: [string, string];
      meta: ParsedTx["meta"];
    } | null>("getTransaction", [
      s.signature,
      { encoding: "base64", maxSupportedTransactionVersion: 0, commitment: "finalized" },
    ]);
    if (!tx || tx.meta?.err) continue;
    let msg: Uint8Array;
    try {
      msg = messageBytes(fromB64(tx.transaction[0]));
    } catch {
      continue;
    }
    if ((await messageHash(msg)) !== hash) continue;
    return { signature: s.signature, msg, meta: tx.meta };
  }
  return null;
}

/**
 * Legacy x402 receipts (`gift:` memo): the payment must be paid for by a configured facilitator
 * and move USDC from the wallet to a configured merchant payTo. A transfer between arbitrary
 * wallets with a copied memo earns nothing.
 */
async function merchantPayment(
  wallet: string,
  receipt: string,
  receiptTime: number | null,
  hash: string,
  rpc: Rpc,
  merchant: MerchantConfig,
): Promise<{ signature: string; paid: bigint } | null> {
  const found = await findPayment(wallet, receipt, receiptTime, hash, rpc);
  if (!found) return null;
  const payer = feePayerOf(found.msg);
  // x402: a configured facilitator pays the network fee, and the USDC reaches the merchant.
  if (payer === wallet || !merchant.feePayers.includes(payer)) return null;
  const out = -usdcDelta(found.meta, wallet);
  let got = 0n;
  for (const p of merchant.payTo) if (p !== wallet) got += usdcDelta(found.meta, p);
  const paid = out < got ? out : got;
  if (paid <= 0n) return null;
  return { signature: found.signature, paid };
}

/**
 * Every owner, and every token account, whose USDC balance rose in a transaction, except `wallet`'s.
 * Token accounts are resolved from the message's static keys, then the loaded lookup-table keys.
 */
export function usdcDestinations(
  msg: Uint8Array,
  meta: ParsedTx["meta"],
  wallet: string,
): string[] {
  const keys = [
    ...staticKeys(msg),
    ...(meta?.loadedAddresses?.writable ?? []),
    ...(meta?.loadedAddresses?.readonly ?? []),
  ];
  const by = new Map<string, { owner?: string; index?: number; d: bigint }>();
  const add = (b: Balance, sign: bigint) => {
    if (b.mint !== USDC_MINT) return;
    const id = b.accountIndex !== undefined ? `i${b.accountIndex}` : `o${b.owner}`;
    const cur = by.get(id) ?? {
      ...(b.owner ? { owner: b.owner } : {}),
      ...(b.accountIndex !== undefined ? { index: b.accountIndex } : {}),
      d: 0n,
    };
    cur.d += sign * BigInt(b.uiTokenAmount.amount);
    by.set(id, cur);
  };
  for (const b of meta?.postTokenBalances ?? []) add(b, 1n);
  for (const b of meta?.preTokenBalances ?? []) add(b, -1n);
  const out = new Set<string>();
  for (const v of by.values()) {
    if (v.d <= 0n || v.owner === wallet) continue;
    if (v.owner) out.add(v.owner);
    const account = v.index !== undefined ? keys[v.index] : undefined;
    if (account && account !== wallet) out.add(account);
  }
  return [...out];
}

/** The static account keys of a (legacy or v0) message. */
function staticKeys(msg: Uint8Array): string[] {
  let i = ((msg[0] ?? 0) & 0x80 ? 1 : 0) + 3;
  let n = 0;
  let shift = 0;
  for (;;) {
    const b = msg[i++];
    if (b === undefined) return [];
    n |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  const keys: string[] = [];
  for (let k = 0; k < n && i + 32 <= msg.length; k++, i += 32)
    keys.push(base58(msg.slice(i, i + 32)));
  return keys;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += (digits[i] as number) << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "";
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += "1";
  }
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i] as number];
  return out;
}

/** First account key of a (legacy or v0) message: its fee payer. */
export function feePayerOf(msg: Uint8Array): string {
  const off = (msg[0] ?? 0) & 0x80 ? 1 : 0;
  // header (3 bytes), then the key count as a short vec (one byte up to 127 keys)
  const start = off + 3 + 1;
  return base58(msg.slice(start, start + 32));
}

/** Total points per wallet, largest first. */
export function pointsByWallet(entries: LedgerEntry[]): { wallet: string; points: number }[] {
  const m = new Map<string, number>();
  for (const e of entries) m.set(e.wallet, (m.get(e.wallet) ?? 0) + e.points);
  return [...m.entries()]
    .map(([wallet, points]) => ({ wallet, points }))
    .filter((r) => r.points > 0)
    .sort((a, b) => b.points - a.points || (a.wallet < b.wallet ? -1 : 1));
}
