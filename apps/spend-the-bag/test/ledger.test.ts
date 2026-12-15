import { readFileSync } from "node:fs";
import { buildX402UsdcTransfer } from "@long-tail/core";
import { VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { allocate, batches, buildAirdropTxs, DEFAULT_PER_TX, toBase, toCsv } from "../lib/airdrop";
import { CHARITIES, charityById } from "../lib/charities";
import {
  feePayerOf,
  giftMemo,
  giveMemo,
  type LedgerEntry,
  messageBytes,
  messageHash,
  pointsByWallet,
  pointsFor,
  type Rpc,
  rebuildLedger,
  USDC_MINT,
} from "../lib/ledger";

const REF = "BFK9TLC3edb13K6v4YyH3DwPb5DSUpkWvb7XnqCL9b4F";
const ALICE = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const BOB = "AzobjEFXRyaE4BkSyiFwsq3BCU2mRqp4HNTS98aE9M1S";
const MERCHANT = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const FACILITATOR = "ABytMySviqganXkCUAqNNmHXA483JGvdhzTBqWHwScQ1";
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const CHARITY = CHARITIES[0] as (typeof CHARITIES)[number];
const MERCH = { payTo: [MERCHANT], feePayers: [FACILITATOR] };

describe("points rule", () => {
  it("is one point per whole US cent of USDC, rounded down", () => {
    expect(pointsFor(10_000n)).toBe(1);
    expect(pointsFor(9_999n)).toBe(0);
    expect(pointsFor(5_000_000n)).toBe(500);
    expect(pointsFor(1_234_567n)).toBe(123);
    expect(pointsFor(0n)).toBe(0);
    expect(pointsFor(-50_000n)).toBe(0);
  });
});

const bal = (owner: string, amount: bigint, mint = USDC_MINT) => ({
  accountIndex: 1,
  mint,
  owner,
  uiTokenAmount: { amount: amount.toString() },
});

/** A jsonParsed transaction as getTransaction returns it. */
function parsedTx(o: {
  payer: string;
  memo: string;
  deltas: [string, bigint][];
  blockTime?: number;
  err?: unknown;
  reference?: boolean;
  memos?: number;
}) {
  return {
    blockTime: o.blockTime ?? 1_765_000_000,
    meta: {
      err: o.err ?? null,
      preTokenBalances: o.deltas.map(([w]) => bal(w, 100_000_000n)),
      postTokenBalances: o.deltas.map(([w, d]) => bal(w, 100_000_000n + d)),
    },
    transaction: {
      message: {
        accountKeys: [
          { pubkey: o.payer, signer: true },
          ...(o.reference === false ? [] : [{ pubkey: REF, signer: false }]),
        ],
        instructions: Array.from({ length: o.memos ?? 1 }, () => ({
          program: "spl-memo",
          parsed: o.memo,
        })),
      },
    },
  };
}

/** Mock RPC over a fixed set of transactions, newest first per address. */
function mockRpc(
  byAddress: Record<string, { signature: string; blockTime?: number; err?: unknown }[]>,
  parsed: Record<string, unknown>,
  raw: Record<string, { transaction: [string, string]; meta: unknown }> = {},
) {
  const calls: string[] = [];
  const rpc: Rpc = async <T>(method: string, params: unknown[]) => {
    calls.push(method);
    if (method === "getSignaturesForAddress") {
      const [addr, opts] = params as [string, { limit: number; before?: string }];
      let list = byAddress[addr] ?? [];
      if (opts.before) list = list.slice(list.findIndex((s) => s.signature === opts.before) + 1);
      return list.slice(0, opts.limit).map((s) => ({ err: null, ...s })) as T;
    }
    if (method === "getTransaction") {
      const [sig, opts] = params as [string, { encoding: string }];
      return ((opts.encoding === "base64" ? raw[sig] : parsed[sig]) ?? null) as T;
    }
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, calls };
}

async function giftPayment(owner: string, amount: bigint) {
  const b64 = await buildX402UsdcTransfer({
    owner,
    payTo: MERCHANT,
    feePayer: FACILITATOR,
    amount,
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 10n,
  });
  const hash = await messageHash(
    VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message.serialize(),
  );
  return { b64, hash };
}

describe("ledger rebuild", () => {
  it("scores donations by what the charity received, and gift cards by the payment", async () => {
    const pay = await giftPayment(BOB, 5_000_000n);
    const { rpc } = mockRpc(
      {
        [REF]: [
          { signature: "giftReceipt", blockTime: 1_765_000_100 },
          { signature: "give1", blockTime: 1_765_000_000 },
        ],
        [BOB]: [
          { signature: "otherBobTx", blockTime: 1_765_000_090 },
          { signature: "giftPay", blockTime: 1_765_000_080 },
        ],
      },
      {
        give1: parsedTx({
          payer: ALICE,
          memo: giveMemo(CHARITY.id, 12_340_000n),
          // The fee (0.617) leaves Alice too; only the charity's side counts.
          deltas: [
            [ALICE, -12_957_000n],
            [CHARITY.wallet, 12_340_000n],
          ],
        }),
        giftReceipt: parsedTx({
          payer: BOB,
          memo: giftMemo(5_000_000n, pay.hash),
          deltas: [[BOB, -250_000n]],
          blockTime: 1_765_000_100,
        }),
      },
      {
        otherBobTx: { transaction: ["AA==", "base64"], meta: { err: null } },
        giftPay: {
          transaction: [pay.b64, "base64"],
          meta: {
            err: null,
            preTokenBalances: [bal(BOB, 9_000_000n), bal(MERCHANT, 0n)],
            postTokenBalances: [bal(BOB, 4_000_000n), bal(MERCHANT, 5_000_000n)],
          },
        },
      },
    );
    const ledger = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      merchant: MERCH,
      rpc,
    });
    expect(ledger.complete).toBe(true);
    expect(ledger.entries).toEqual<LedgerEntry[]>([
      {
        signature: "give1",
        wallet: ALICE,
        kind: "give",
        usdcBase: "12340000",
        points: 1234,
        blockTime: 1_765_000_000,
        charityId: CHARITY.id,
      },
      {
        signature: "giftReceipt",
        wallet: BOB,
        kind: "gift",
        usdcBase: "5000000",
        points: 500,
        blockTime: 1_765_000_100,
        paymentSignature: "giftPay",
      },
    ]);
    expect(pointsByWallet(ledger.entries)).toEqual([
      { wallet: ALICE, points: 1234 },
      { wallet: BOB, points: 500 },
    ]);
  });

  it("ignores the memo's amount: points come from USDC moved on chain", async () => {
    const { rpc } = mockRpc(
      { [REF]: [{ signature: "g" }] },
      {
        g: parsedTx({
          payer: ALICE,
          memo: giveMemo(CHARITY.id, 50_000_000n),
          deltas: [
            [ALICE, -1_000_000n],
            [CHARITY.wallet, 1_000_000n],
          ],
        }),
      },
    );
    const { entries } = await rebuildLedger({ reference: REF, charities: CHARITIES, rpc });
    expect(entries[0]?.points).toBe(100);
  });

  it("scores a SOL-only donation at the SOL price, verified against lamport deltas", async () => {
    const solCharity = charityById("world-aid-network") as (typeof CHARITIES)[number];
    // accountKeys order matches the balances: payer, charity, reference.
    const tx = {
      blockTime: 1_765_000_000,
      meta: {
        err: null,
        preBalances: [10_000_000_000, 0, 1],
        postBalances: [9_500_000_000, 500_000_000, 1],
        preTokenBalances: [],
        postTokenBalances: [],
      },
      transaction: {
        message: {
          accountKeys: [
            { pubkey: ALICE, signer: true },
            { pubkey: solCharity.wallet, signer: false },
            { pubkey: REF, signer: false },
          ],
          instructions: [{ program: "spl-memo", parsed: giveMemo(solCharity.id, 10_000_000n) }],
        },
      },
    };
    const { rpc } = mockRpc({ [REF]: [{ signature: "solGive" }] }, { solGive: tx });
    const ledger = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      merchant: MERCH,
      rpc,
      solUsd: 150,
    });
    // 0.5 SOL at $150 = $75 -> 75,000,000 base units -> 7,500 points.
    expect(ledger.entries).toEqual<LedgerEntry[]>([
      {
        signature: "solGive",
        wallet: ALICE,
        kind: "give",
        usdcBase: "75000000",
        points: 7500,
        blockTime: 1_765_000_000,
        charityId: solCharity.id,
      },
    ]);
    // Without a SOL price the entry stays unscored rather than cached.
    const unpriced = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      merchant: MERCH,
      rpc,
    });
    expect(unpriced.entries).toEqual([]);
  });

  it("rejects failed, foreign, malformed and unknown-charity transactions", async () => {
    const ok = (payer: string, memo: string, extra: Partial<Parameters<typeof parsedTx>[0]> = {}) =>
      parsedTx({
        payer,
        memo,
        deltas: [
          [payer, -1_000_000n],
          [CHARITY.wallet, 1_000_000n],
        ],
        ...extra,
      });
    const memo = giveMemo(CHARITY.id, 1_000_000n);
    const { rpc } = mockRpc(
      {
        [REF]: [
          { signature: "errListed", err: { InstructionError: [0, "x"] } },
          { signature: "errMeta" },
          { signature: "noMemo" },
          { signature: "twoMemos" },
          { signature: "unknownCharity" },
          { signature: "selfGift" },
          { signature: "noRef" },
          { signature: "missing" },
        ],
      },
      {
        errMeta: ok(ALICE, memo, { err: { InstructionError: [0, "x"] } }),
        noMemo: ok(ALICE, "hello"),
        twoMemos: ok(ALICE, memo, { memos: 2 }),
        unknownCharity: ok(ALICE, giveMemo("someone-else", 1_000_000n)),
        selfGift: parsedTx({
          payer: CHARITY.wallet,
          memo,
          deltas: [[CHARITY.wallet, 1_000_000n]],
        }),
        noRef: ok(ALICE, memo, { reference: false }),
      },
    );
    const { entries } = await rebuildLedger({ reference: REF, charities: CHARITIES, rpc });
    expect(entries).toEqual([]);
  });

  it("counts a gift card payment once, and never one the wallet paid the fee for itself", async () => {
    const pay = await giftPayment(BOB, 2_000_000n);
    // Same message, but the wallet is its own fee payer: not an x402 merchant payment.
    const selfPaid = await buildX402UsdcTransfer({
      owner: BOB,
      payTo: MERCHANT,
      feePayer: BOB,
      amount: 1_000_000n,
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 10n,
    });
    const selfMsg = messageBytes(Buffer.from(selfPaid, "base64"));
    expect(feePayerOf(selfMsg)).toBe(BOB);
    const selfHash = await messageHash(selfMsg);
    const receipt = (memo: string, t: number) =>
      parsedTx({ payer: BOB, memo, deltas: [], blockTime: t });
    const { rpc } = mockRpc(
      {
        [REF]: [
          { signature: "r3", blockTime: 1_765_000_300 },
          { signature: "r2", blockTime: 1_765_000_200 },
          { signature: "r1", blockTime: 1_765_000_100 },
        ],
        [BOB]: [
          { signature: "r3", blockTime: 1_765_000_300 },
          { signature: "self", blockTime: 1_765_000_250 },
          { signature: "r1", blockTime: 1_765_000_100 },
          { signature: "p", blockTime: 1_765_000_050 },
        ],
      },
      {
        r1: receipt(giftMemo(2_000_000n, pay.hash), 1_765_000_100),
        r2: receipt(giftMemo(2_000_000n, pay.hash), 1_765_000_200),
        r3: receipt(giftMemo(1_000_000n, selfHash), 1_765_000_300),
      },
      {
        self: {
          transaction: [selfPaid, "base64"],
          meta: {
            err: null,
            preTokenBalances: [bal(BOB, 1_000_000n)],
            postTokenBalances: [bal(BOB, 0n)],
          },
        },
        p: {
          transaction: [pay.b64, "base64"],
          meta: {
            err: null,
            preTokenBalances: [bal(BOB, 2_000_000n), bal(MERCHANT, 0n)],
            postTokenBalances: [bal(BOB, 0n), bal(MERCHANT, 2_000_000n)],
          },
        },
      },
    );
    const { entries } = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      merchant: MERCH,
      rpc,
    });
    expect(entries.map((e) => [e.signature, e.points])).toEqual([["r1", 200]]);
  });

  it("awards nothing for a USDC transfer that isn't to the configured merchant via its facilitator", async () => {
    const EVE = "GqNHvBc9yTDQhv3hNvdUuxxDtpVQrsq5Gq8MXN6vTdXg";
    const MALLORY = "HvR5zqCwkbg3G4fXR8m8sYk8FnAiPWbK1Qd4Q4eQFXRb";
    const build = (payTo: string, feePayer: string) =>
      buildX402UsdcTransfer({
        owner: BOB,
        payTo,
        feePayer,
        amount: 3_000_000n,
        blockhash: BLOCKHASH,
        lastValidBlockHeight: 10n,
      });
    // Bob pays his own second wallet, fee paid by a wallet he controls; then copies the memo.
    const toSelf = await build(EVE, MALLORY);
    // Same, but naming the real facilitator as fee payer: the USDC still never reaches the merchant.
    const toSelfRealFac = await build(EVE, FACILITATOR);
    // Pays the merchant, but through an unlisted fee payer.
    const badFac = await build(MERCHANT, MALLORY);
    const hashOf = (b64: string) => messageHash(messageBytes(Buffer.from(b64, "base64")));
    const raw = (b64: string, to: string) => ({
      transaction: [b64, "base64"] as [string, string],
      meta: {
        err: null,
        preTokenBalances: [bal(BOB, 3_000_000n), bal(to, 0n)],
        postTokenBalances: [bal(BOB, 0n), bal(to, 3_000_000n)],
      },
    });
    const receipt = async (b64: string, t: number) =>
      parsedTx({
        payer: BOB,
        memo: giftMemo(3_000_000n, await hashOf(b64)),
        deltas: [],
        blockTime: t,
      });
    const { rpc } = mockRpc(
      {
        [REF]: [
          { signature: "r3", blockTime: 1_765_000_300 },
          { signature: "r2", blockTime: 1_765_000_200 },
          { signature: "r1", blockTime: 1_765_000_100 },
        ],
        [BOB]: [
          { signature: "r3", blockTime: 1_765_000_300 },
          { signature: "p3", blockTime: 1_765_000_290 },
          { signature: "r2", blockTime: 1_765_000_200 },
          { signature: "p2", blockTime: 1_765_000_190 },
          { signature: "r1", blockTime: 1_765_000_100 },
          { signature: "p1", blockTime: 1_765_000_090 },
        ],
      },
      {
        r1: await receipt(toSelf, 1_765_000_100),
        r2: await receipt(toSelfRealFac, 1_765_000_200),
        r3: await receipt(badFac, 1_765_000_300),
      },
      { p1: raw(toSelf, EVE), p2: raw(toSelfRealFac, EVE), p3: raw(badFac, MERCHANT) },
    );
    const scored = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      merchant: MERCH,
      rpc,
    });
    expect(scored.entries).toEqual([]);
  });

  it("awards no gift card points when no merchant is configured", async () => {
    const pay = await giftPayment(BOB, 1_000_000n);
    const { rpc } = mockRpc(
      {
        [REF]: [{ signature: "r", blockTime: 1_765_000_100 }],
        [BOB]: [{ signature: "r" }, { signature: "p" }],
      },
      { r: parsedTx({ payer: BOB, memo: giftMemo(1_000_000n, pay.hash), deltas: [] }) },
      {
        p: {
          transaction: [pay.b64, "base64"],
          meta: {
            err: null,
            preTokenBalances: [bal(BOB, 1_000_000n), bal(MERCHANT, 0n)],
            postTokenBalances: [bal(BOB, 0n), bal(MERCHANT, 1_000_000n)],
          },
        },
      },
    );
    const { entries } = await rebuildLedger({ reference: REF, charities: CHARITIES, rpc });
    expect(entries).toEqual([]);
  });

  it("filters by wallet and by time, caches final results, and flags a capped scan", async () => {
    const give = (payer: string, t: number) =>
      parsedTx({
        payer,
        memo: giveMemo(CHARITY.id, 1_000_000n),
        deltas: [
          [payer, -1_000_000n],
          [CHARITY.wallet, 1_000_000n],
        ],
        blockTime: t,
      });
    const list = [
      { signature: "c", blockTime: 300 },
      { signature: "b", blockTime: 200 },
      { signature: "a", blockTime: 100 },
    ];
    const { rpc, calls } = mockRpc(
      { [REF]: list },
      { a: give(ALICE, 100), b: give(BOB, 200), c: give(ALICE, 300) },
    );
    const cache = new Map();
    const mine = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      rpc,
      wallet: ALICE,
      cache,
    });
    expect(mine.entries.map((e) => e.signature)).toEqual(["a", "c"]);
    const since = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      rpc,
      since: 150,
      cache,
    });
    expect(since.entries.map((e) => e.signature)).toEqual(["b", "c"]);
    // Three transactions, each fetched once across both scans.
    expect(calls.filter((c) => c === "getTransaction")).toHaveLength(3);
    const capped = await rebuildLedger({
      reference: REF,
      charities: CHARITIES,
      rpc,
      pageSize: 1,
      maxPages: 2,
      cache,
    });
    expect(capped.complete).toBe(false);
    expect(capped.entries.map((e) => e.signature)).toEqual(["b", "c"]);
  });
});

describe("airdrop preparation", () => {
  const TREASURY = MERCHANT;
  const MINT = FACILITATOR;
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

  it("converts the rate exactly and leaves out wallets that would get nothing", () => {
    expect(toBase("1", 6)).toBe(1_000_000n);
    expect(toBase("0.5", 6)).toBe(500_000n);
    expect(toBase("0.000001", 6)).toBe(1n);
    expect(() => toBase("0.0000001", 6)).toThrow(/decimals/);
    expect(() => toBase("-1", 6)).toThrow();
    const rows = allocate(
      [
        { wallet: ALICE, points: 1234 },
        { wallet: BOB, points: 0 },
      ],
      "0.5",
      6,
    );
    expect(rows).toEqual([{ wallet: ALICE, points: 1234, amount: 617_000_000n }]);
    expect(toCsv(rows, 6)).toBe(`wallet,points,amount\n${ALICE},1234,617.000000`);
  });

  it("splits recipients into batches", () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batches([], 3)).toEqual([]);
    expect(() => batches([1], 0)).toThrow();
  });

  it("builds unsigned transfers from the treasury, each within the size limit", () => {
    const wallets = [ALICE, BOB, CHARITY.wallet, REF, MINT, TREASURY, FACILITATOR, MERCHANT];
    const rows = Array.from({ length: 19 }, (_, i) => ({
      wallet: wallets[i % wallets.length] as string,
      points: i + 1,
      amount: BigInt(i + 1) * 1000n,
    }));
    const txs = buildAirdropTxs({
      mint: MINT,
      treasury: TREASURY,
      tokenProgram: TOKEN,
      decimals: 6,
      rows,
      blockhash: BLOCKHASH,
    });
    expect(txs).toHaveLength(Math.ceil(19 / DEFAULT_PER_TX));
    let total = 0n;
    for (const b64 of txs) {
      const bytes = Buffer.from(b64, "base64");
      expect(bytes.length).toBeLessThanOrEqual(1232);
      const tx = VersionedTransaction.deserialize(bytes);
      expect(tx.message.staticAccountKeys[0]?.toBase58()).toBe(TREASURY);
      expect(tx.signatures).toHaveLength(1);
      expect(tx.signatures.every((s) => s.every((b) => b === 0))).toBe(true);
      for (const ix of tx.message.compiledInstructions)
        if (ix.data[0] === 12 && ix.data.length === 10)
          total += Buffer.from(ix.data).readBigUInt64LE(1);
    }
    expect(total).toBe(rows.reduce((t, r) => t + r.amount, 0n));
  });

  it("the airdrop script never loads or asks for a key", () => {
    const src = readFileSync(new URL("../scripts/dust-airdrop.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/Keypair|secretKey|fromSecretKey|privateKey|\.json["']\s*\)/);
    expect(src).not.toMatch(/sendTransaction|sendRawTransaction/);
  });
});
