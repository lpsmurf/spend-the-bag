import { randomBytes } from "node:crypto";
import { associatedTokenAddress, buildX402UsdcTransfer, CallLog } from "@long-tail/core";
import { VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { CHARITIES } from "../lib/charities";
import {
  type GiftOrderCheck,
  giftMemo,
  giftMemo2,
  type LedgerEntry,
  MAX_GIFT_MEMO,
  messageHash,
  parseMemo,
  type Rpc,
  rebuildLedger,
  USDC_MINT,
  usdcDestinations,
} from "../lib/ledger";
import { CryptorefillsMcpClient } from "../lib/server/cryptorefills-mcp";
import { giftReceiptKey, sealOrderToken, unsealOrderToken } from "../lib/server/gift-seal";
import { type FinalOrder, giftOrderVerifier } from "../lib/server/points";

const REF = "BFK9TLC3edb13K6v4YyH3DwPb5DSUpkWvb7XnqCL9b4F";
const ALICE = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const BOB = "AzobjEFXRyaE4BkSyiFwsq3BCU2mRqp4HNTS98aE9M1S";
const BOB2 = "GqNHvBc9yTDQhv3hNvdUuxxDtpVQrsq5Gq8MXN6vTdXg";
const ORDER_WALLET = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const ORDER_A = "3f0e4c1a-2b5d-4e6f-8a9b-0c1d2e3f4a5b";
const ORDER_B = "7c2d9e10-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
// A realistic-length order token (the provider's format is not documented).
const TOKEN = "ot_2b1c8d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c";
const KEY = randomBytes(32);
const HASH = "0123456789abcdef0123456789abcdef";

describe("gift seal", () => {
  const ctx = { wallet: BOB, orderId: ORDER_A, paymentHash: HASH };

  it("round-trips, and only for the same wallet, order and payment", () => {
    const sealed = sealOrderToken(KEY, TOKEN, ctx);
    expect(sealed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(unsealOrderToken(KEY, sealed, ctx)).toBe(TOKEN);
    expect(unsealOrderToken(KEY, sealed, { ...ctx, wallet: ALICE })).toBeNull();
    expect(unsealOrderToken(KEY, sealed, { ...ctx, orderId: ORDER_B })).toBeNull();
    expect(unsealOrderToken(KEY, sealed, { ...ctx, paymentHash: "f".repeat(32) })).toBeNull();
    expect(unsealOrderToken(randomBytes(32), sealed, ctx)).toBeNull();
  });

  it("rejects a tampered or malformed blob", () => {
    const raw = Buffer.from(sealOrderToken(KEY, TOKEN, ctx), "base64url");
    for (const i of [0, 13, raw.length - 1]) {
      const t = Buffer.from(raw);
      t[i] = (t[i] ?? 0) ^ 1;
      expect(unsealOrderToken(KEY, t.toString("base64url"), ctx)).toBeNull();
    }
    expect(unsealOrderToken(KEY, "short", ctx)).toBeNull();
    expect(unsealOrderToken(KEY, "not base64url!", ctx)).toBeNull();
  });

  it("is unavailable without a valid key", () => {
    expect(giftReceiptKey({})).toBeNull();
    expect(giftReceiptKey({ GIFT_RECEIPT_KEY: "" })).toBeNull();
    expect(giftReceiptKey({ GIFT_RECEIPT_KEY: randomBytes(16).toString("base64") })).toBeNull();
    expect(giftReceiptKey({ GIFT_RECEIPT_KEY: "not a key" })).toBeNull();
    expect(giftReceiptKey({ GIFT_RECEIPT_KEY: KEY.toString("base64") })?.equals(KEY)).toBe(true);
  });
});

describe("gift2 memo", () => {
  it("parses, and stays well under the memo limit with a realistic token", () => {
    const sealed = sealOrderToken(KEY, TOKEN, { wallet: BOB, orderId: ORDER_A, paymentHash: HASH });
    const memo = giftMemo2(123_456_780_000n, HASH, ORDER_A, sealed);
    expect(memo.length).toBeLessThan(MAX_GIFT_MEMO);
    expect(parseMemo(memo)).toEqual({
      kind: "gift2",
      paymentHash: HASH,
      orderId: ORDER_A,
      sealed,
    });
    expect(parseMemo(giftMemo(5_000_000n, HASH))).toEqual({ kind: "gift", paymentHash: HASH });
    expect(parseMemo(giftMemo2(5_000_000n, HASH, "bad.id", sealed))).toBeNull();
    expect(parseMemo(giftMemo2(5_000_000n, HASH, "x".repeat(81), sealed))).toBeNull();
    expect(parseMemo(giftMemo2(5_000_000n, HASH, ORDER_A, "tooShort"))).toBeNull();
    expect(parseMemo(`${giftMemo2(5_000_000n, HASH, ORDER_A, sealed)} extra`)).toBeNull();
  });
});

const bal = (owner: string, amount: bigint, accountIndex = 99) => ({
  accountIndex,
  mint: USDC_MINT,
  owner,
  uiTokenAmount: { amount: amount.toString() },
});

const receiptTx = (payer: string, memo: string, blockTime: number) => ({
  blockTime,
  meta: { err: null, preTokenBalances: [], postTokenBalances: [] },
  transaction: {
    message: {
      accountKeys: [
        { pubkey: payer, signer: true },
        { pubkey: REF, signer: false },
      ],
      instructions: [{ program: "spl-memo", parsed: memo }],
    },
  },
});

/** A payment the wallet pays for itself (as quoteOrder builds it), and its message hash. */
async function payment(owner: string, to: string, amount: bigint) {
  const b64 = await buildX402UsdcTransfer({
    owner,
    payTo: to,
    feePayer: owner,
    amount,
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 10n,
  });
  const msg = VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message;
  const destIndex = msg.staticAccountKeys
    .map((k) => k.toBase58())
    .indexOf(await associatedTokenAddress(to, USDC_MINT));
  const raw = {
    transaction: [b64, "base64"] as [string, string],
    meta: {
      err: null,
      preTokenBalances: [bal(owner, 10_000_000n, 1), bal(to, 0n, destIndex)],
      postTokenBalances: [bal(owner, 10_000_000n - amount, 1), bal(to, amount, destIndex)],
    },
  };
  return { b64, raw, hash: await messageHash(msg.serialize()) };
}

function mockRpc(
  byAddress: Record<string, { signature: string; blockTime?: number }[]>,
  parsed: Record<string, unknown>,
  raw: Record<string, unknown>,
): Rpc {
  return async <T>(method: string, params: unknown[]) => {
    if (method === "getSignaturesForAddress") {
      const [addr, opts] = params as [string, { limit: number; before?: string }];
      let list = byAddress[addr] ?? [];
      if (opts.before) list = list.slice(list.findIndex((s) => s.signature === opts.before) + 1);
      return list.slice(0, opts.limit).map((s) => ({ err: null, ...s })) as T;
    }
    const [sig, opts] = params as [string, { encoding: string }];
    return ((opts.encoding === "base64" ? raw[sig] : parsed[sig]) ?? null) as T;
  };
}

/** Fake Cryptorefills MCP: getOrderStatus answers per order id; counts calls. */
function provider(answer: (orderId: string, token: string) => unknown) {
  const calls: string[] = [];
  const fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const args = body.params.arguments as { order_id: string; order_token: string };
    calls.push(args.order_id);
    const payload = answer(args.order_id, args.order_token);
    if (payload instanceof Error) throw payload;
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: { structuredContent: { result: payload }, content: [] },
      }),
      { status: 200 },
    );
  }) as typeof globalThis.fetch;
  const log = new CallLog();
  return { client: new CryptorefillsMcpClient({ fetch, log }), calls, log };
}

const paidStatus = (orderId: string, extra: Record<string, unknown> = {}) => ({
  order_id: orderId,
  order_state: "Done",
  payment_state: "PaymentReceived",
  coin: "USDC",
  network: "Solana",
  coin_amount: "4.50",
  wallet_address: ORDER_WALLET,
  ...extra,
});

/** One wallet's paid order: payment p, then receipt r carrying the sealed memo. */
async function scenario(o: {
  payer: string;
  to: string;
  amount: bigint;
  orderId: string;
  /** Seal for this wallet/hash instead (copied memo). */
  sealFor?: { wallet: string; hash: string };
}) {
  const p = await payment(o.payer, o.to, o.amount);
  const sealed = sealOrderToken(KEY, TOKEN, {
    wallet: o.sealFor?.wallet ?? o.payer,
    orderId: o.orderId,
    paymentHash: o.sealFor?.hash ?? p.hash,
  });
  const memo = giftMemo2(o.amount, p.hash, o.orderId, sealed);
  return { p, memo };
}

describe("ledger: gift2 receipts", () => {
  const run = async (
    s: { p: { raw: unknown }; memo: string },
    payer: string,
    verify?: Parameters<typeof rebuildLedger>[0]["verifyGiftOrder"],
    cache?: Map<string, LedgerEntry | null>,
  ) =>
    rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      rpc: mockRpc(
        {
          [REF]: [{ signature: "r", blockTime: 1_765_000_100 }],
          [payer]: [
            { signature: "r", blockTime: 1_765_000_100 },
            { signature: "p", blockTime: 1_765_000_090 },
          ],
        },
        { r: receiptTx(payer, s.memo, 1_765_000_100) },
        { p: s.p.raw },
      ),
      ...(verify ? { verifyGiftOrder: verify } : {}),
      ...(cache ? { cache } : {}),
    });

  it("(a) scores a paid order: the smaller of what left the wallet and the order's amount", async () => {
    const s = await scenario({
      payer: BOB,
      to: ORDER_WALLET,
      amount: 5_000_000n,
      orderId: ORDER_A,
    });
    const { client, calls } = provider((id) => paidStatus(id));
    const ledger = await run(s, BOB, giftOrderVerifier(KEY, client, new Map()));
    expect(ledger.complete).toBe(true);
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.entries[0]).toMatchObject({
      wallet: BOB,
      kind: "gift",
      usdcBase: "4500000",
      points: 450,
      paymentSignature: "p",
      orderId: ORDER_A,
      orderSource: { source: "cryptorefills", endpoint: "mcp:getOrderStatus" },
    });
    expect(calls).toEqual([ORDER_A]);
    // An order asking more than was paid scores only what was paid.
    const more = provider((id) => paidStatus(id, { coin_amount: "9.00" }));
    const l2 = await run(s, BOB, giftOrderVerifier(KEY, more.client, new Map()));
    expect(l2.entries[0]?.points).toBe(500);
  });

  it("matches the provider's payment address as owner or token account", async () => {
    const s = await scenario({
      payer: BOB,
      to: ORDER_WALLET,
      amount: 5_000_000n,
      orderId: ORDER_A,
    });
    const ata = await associatedTokenAddress(ORDER_WALLET, USDC_MINT);
    const { client } = provider((id) => paidStatus(id, { wallet_address: ata }));
    expect((await run(s, BOB, giftOrderVerifier(KEY, client, new Map()))).entries).toHaveLength(1);
    const tx = s.p.raw;
    const destinations = usdcDestinations(
      VersionedTransaction.deserialize(
        Buffer.from(tx.transaction[0], "base64"),
      ).message.serialize(),
      tx.meta,
      BOB,
    );
    expect(destinations.sort()).toEqual([ORDER_WALLET, ata].sort());
  });

  it("(b) scores nothing when the order is not paid, or paid to another address", async () => {
    const s = await scenario({
      payer: BOB,
      to: ORDER_WALLET,
      amount: 5_000_000n,
      orderId: ORDER_A,
    });
    for (const status of [
      { order_id: ORDER_A, order_state: "Expired", payment_state: "Expired" },
      { order_id: ORDER_A, order_state: "Canceled" },
      paidStatus(ORDER_A, { wallet_address: BOB2 }),
      paidStatus(ORDER_A, { coin: "BTC" }),
      paidStatus(ORDER_A, { network: "Ethereum" }),
    ]) {
      const { client } = provider(() => status);
      const ledger = await run(s, BOB, giftOrderVerifier(KEY, client, new Map()));
      expect(ledger.entries).toEqual([]);
      expect(ledger.complete).toBe(true);
    }
    const nothing = await run(s, BOB, async () => null);
    expect(nothing.entries).toEqual([]);
  });

  it("(c) scores one order once, even behind two payments", async () => {
    const p1 = await payment(BOB, ORDER_WALLET, 2_000_000n);
    const p2 = await payment(BOB, ORDER_WALLET, 3_000_000n);
    // A verifier that would accept anything: the ledger itself must still count the order once.
    const verify = async (): Promise<GiftOrderCheck> => ({ usdcBase: 5_000_000n });
    const memo = (h: string) => giftMemo2(2_000_000n, h, ORDER_A, "A".repeat(60));
    const ledger = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      rpc: mockRpc(
        {
          [REF]: [
            { signature: "r2", blockTime: 1_765_000_200 },
            { signature: "r1", blockTime: 1_765_000_100 },
          ],
          [BOB]: [
            { signature: "r2", blockTime: 1_765_000_200 },
            { signature: "p2", blockTime: 1_765_000_190 },
            { signature: "r1", blockTime: 1_765_000_100 },
            { signature: "p1", blockTime: 1_765_000_090 },
          ],
        },
        {
          r1: receiptTx(BOB, memo(p1.hash), 1_765_000_100),
          r2: receiptTx(BOB, memo(p2.hash), 1_765_000_200),
        },
        { p1: p1.raw, p2: p2.raw },
      ),
      verifyGiftOrder: verify,
    });
    expect(ledger.entries.map((e) => [e.signature, e.points])).toEqual([["r1", 200]]);
  });

  it("(d) a self-transfer with another wallet's copied order earns nothing", async () => {
    // Alice really bought order A. Bob sends USDC to his own second wallet and copies her order
    // id and sealed token into his receipt.
    const alice = await scenario({
      payer: ALICE,
      to: ORDER_WALLET,
      amount: 5_000_000n,
      orderId: ORDER_A,
    });
    const bobPay = await payment(BOB, BOB2, 5_000_000n);
    const parsed = parseMemo(alice.memo);
    if (parsed?.kind !== "gift2") throw new Error("memo");
    const copied = giftMemo2(5_000_000n, bobPay.hash, ORDER_A, parsed.sealed);
    const { client, calls } = provider((id) => paidStatus(id));
    const ledger = await run(
      { p: bobPay, memo: copied },
      BOB,
      giftOrderVerifier(KEY, client, new Map()),
    );
    expect(ledger.entries).toEqual([]);
    expect(calls).toEqual([]);
    // Same, sealed for Bob's own wallet but for a different payment message.
    const reused = await scenario({
      payer: BOB,
      to: BOB2,
      amount: 5_000_000n,
      orderId: ORDER_B,
      sealFor: { wallet: BOB, hash: alice.p.hash },
    });
    expect((await run(reused, BOB, giftOrderVerifier(KEY, client, new Map()))).entries).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("(e) scores nothing without a verifier", async () => {
    const s = await scenario({
      payer: BOB,
      to: ORDER_WALLET,
      amount: 5_000_000n,
      orderId: ORDER_A,
    });
    const ledger = await run(s, BOB);
    expect(ledger.entries).toEqual([]);
    expect(ledger.complete).toBe(true);
  });

  it("(f) a provider error or an unsettled order is retried, not cached", async () => {
    const s = await scenario({
      payer: BOB,
      to: ORDER_WALLET,
      amount: 5_000_000n,
      orderId: ORDER_A,
    });
    let mode: "down" | "waiting" | "paid" = "down";
    const { client, calls } = provider((id) =>
      mode === "down"
        ? new Error("network")
        : mode === "waiting"
          ? { order_id: id, order_state: "WaitingForPayment", payment_state: "WalletCreated" }
          : paidStatus(id),
    );
    const known = new Map<string, FinalOrder>();
    const verify = giftOrderVerifier(KEY, client, known);
    const cache = new Map<string, LedgerEntry | null>();
    const down = await run(s, BOB, verify, cache);
    expect(down.entries).toEqual([]);
    expect(down.complete).toBe(false);
    expect(cache.has("r")).toBe(false);
    mode = "waiting";
    const waiting = await run(s, BOB, verify, cache);
    expect(waiting.complete).toBe(false);
    expect(cache.has("r")).toBe(false);
    expect(known.size).toBe(0);
    mode = "paid";
    const paid = await run(s, BOB, verify, cache);
    expect(paid.complete).toBe(true);
    expect(paid.entries[0]?.points).toBe(450);
    expect(cache.get("r")?.points).toBe(450);
    // Final: kept per order, no further provider calls.
    await run(s, BOB, verify, new Map());
    expect(calls).toEqual([ORDER_A, ORDER_A, ORDER_A]);
  });
});
