import { associatedTokenAddress, CallLog, MEMO_PROGRAM_ID, USDC_MINT } from "@long-tail/core";
import { PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { CHARITIES, charityById } from "../lib/charities";
import {
  DEFAULT_DONATION_FEE_BPS,
  DEFAULT_GIFT_FEE_BPS,
  donationSplit,
  feeConfigFromEnv,
  feeFor,
  feeLine,
  MAX_FEE_BPS,
  parseBps,
  quoteFee,
} from "../lib/fees";
import { messageHash, parseMemo } from "../lib/ledger";
import { buildGiftReceipt, GiveError, quoteGive } from "../lib/server/give";

const OWNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const FEE_WALLET = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const REFERENCE = "BFK9TLC3edb13K6v4YyH3DwPb5DSUpkWvb7XnqCL9b4F";
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const CHARITY = CHARITIES[0] as (typeof CHARITIES)[number];

describe("charity registry", () => {
  it("every wallet is a valid public key and every entry is sourced", () => {
    expect(CHARITIES.length).toBeGreaterThan(0);
    for (const c of CHARITIES) {
      expect(new PublicKey(c.wallet).toBase58()).toBe(c.wallet);
      expect(c.sourceUrls.length).toBeGreaterThan(0);
      for (const u of [c.url, ...c.sourceUrls]) expect(new URL(u).protocol).toBe("https:");
      expect(c.verifiedBy.length).toBeGreaterThan(0);
      // The id goes into the on-chain memo the ledger parses.
      expect(parseMemo(`spend-the-bag give: ${c.id} 1.00`)).toEqual({
        kind: "give",
        charityId: c.id,
      });
    }
    expect(new Set(CHARITIES.map((c) => c.id)).size).toBe(CHARITIES.length);
  });

  it("holds Serbs for Serbs, For Barič, at its published wallet", () => {
    const c = charityById("serbs-for-serbs-baric");
    expect(c?.wallet).toBe("B2PmnxdL6n3aMBdBEKq23j8m2oSGeWSuw6q2Zp2Bj4ZL");
    expect(c?.accepts).toEqual(["SOL", "USDC", "USDT"]);
    expect(c?.sourceUrls).toContain("https://x.com/SrbiZaSrbe/status/2131734659310489864");
  });
});

describe("service fee", () => {
  it("defaults to 5% for gifts and 1.5% for donations, with a fee wallet", () => {
    const cfg = feeConfigFromEnv({ FEE_WALLET });
    expect(cfg).toEqual({ wallet: FEE_WALLET, giftBps: 500, donationBps: 150 });
    expect(DEFAULT_GIFT_FEE_BPS).toBe(500);
    expect(DEFAULT_DONATION_FEE_BPS).toBe(150);
  });

  it("is zero when the fee wallet is unset or invalid", () => {
    for (const FEE_WALLET of [undefined, "", "not-a-key", "0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl"]) {
      const cfg = feeConfigFromEnv({ FEE_WALLET, GIFT_FEE_BPS: "300" });
      expect(cfg.wallet).toBeNull();
      expect(quoteFee(cfg, "gift", 10_000_000n)).toEqual({ bps: 0, fee: 0n, wallet: null });
      expect(feeLine({ bps: 0, usdc: 0, wallet: null })).toBe("Service fee: none.");
    }
  });

  it("caps at 500 bps and rejects negative, fractional and non-numeric values", () => {
    expect(MAX_FEE_BPS).toBe(500);
    expect(parseBps("600", 500)).toBe(500);
    expect(parseBps("99999999999999999999", 500)).toBe(500);
    expect(parseBps("250", 500)).toBe(250);
    expect(parseBps(undefined, 500)).toBe(500);
    expect(parseBps("  ", 500)).toBe(500);
    for (const bad of ["-5", "NaN", "abc", "1.5", "1e3", "0x10"])
      expect(parseBps(bad, 500)).toBe(0);
    expect(feeFor(1_000_000n, 501)).toBe(0n);
    expect(feeFor(1_000_000n, -1)).toBe(0n);
    expect(feeFor(1_000_000n, Number.NaN)).toBe(0n);
  });

  it("rounds down in integer USDC base units", () => {
    expect(feeFor(1_000_000n, 500)).toBe(50_000n);
    expect(feeFor(1_999_999n, 500)).toBe(99_999n); // 99,999.95 -> 99,999
    expect(feeFor(19n, 500)).toBe(0n);
    expect(feeFor(20n, 500)).toBe(1n);
    expect(feeFor(5_000_000n, 100)).toBe(50_000n);
  });

  it("adds the donation fee on top: the charity gets the full amount", () => {
    const cfg = feeConfigFromEnv({ FEE_WALLET });
    for (const amount of [1_000_000n, 1_234_567n, 50_000_000n]) {
      const s = donationSplit(cfg, amount);
      expect(s.charity).toBe(amount);
      expect(s.total).toBe(amount + s.fee);
      expect(s.fee).toBe((amount * 150n) / 10_000n);
    }
    expect(donationSplit(feeConfigFromEnv({}), 7_000_000n)).toMatchObject({
      charity: 7_000_000n,
      fee: 0n,
      total: 7_000_000n,
    });
  });
});

/** Solana RPC stand-in: every account exists, the wallet holds `usdc` base units. */
function rpcFetch(usdc = "100000000", missing: string[] = []) {
  return (async (_url: string | URL, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    const json = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    if (req.method === "getLatestBlockhash")
      return json({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 10 } });
    if (req.method === "getAccountInfo")
      return json({ value: missing.includes(req.params[0] as string) ? null : { lamports: 1 } });
    if (req.method === "getTokenAccountBalance") return json({ value: { amount: usdc } });
    return new Response("no mock", { status: 404 });
  }) as unknown as typeof fetch;
}

const env = { SOLANA_RPC_URL: "https://rpc.test", FEE_WALLET, APP_REFERENCE: REFERENCE };

function decode(b64: string) {
  const tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const ixs = tx.message.compiledInstructions.map((ix) => ({
    program: keys[ix.programIdIndex],
    accounts: ix.accountKeyIndexes.map((i) => keys[i]),
    data: Buffer.from(ix.data),
  }));
  return { tx, keys, ixs };
}

describe("donation transaction", () => {
  it("sends the chosen amount to the charity, the fee on top, with reference and memo", async () => {
    const q = await quoteGive(
      { owner: OWNER, charityId: CHARITY.id, amountUsdc: 10 },
      env,
      rpcFetch(),
    );
    expect(q.amountUsdc).toBe(10);
    expect(q.fee).toEqual({ bps: 150, usdc: 0.15, wallet: FEE_WALLET });
    expect(q.totalUsdc).toBe(10.15);
    expect(q.memo).toBe(`spend-the-bag give: ${CHARITY.id} 10.00`);
    const { tx, keys, ixs } = decode(q.tx.base64);
    expect(keys[0]).toBe(OWNER); // the user pays the network fee
    expect(tx.signatures.every((s) => s.every((b) => b === 0))).toBe(true); // unsigned
    expect(ixs).toHaveLength(3);
    const [give, fee, memo] = ixs;
    expect(give?.data[0]).toBe(12);
    expect(give?.data.readBigUInt64LE(1)).toBe(10_000_000n);
    expect(give?.accounts[2]).toBe(await associatedTokenAddress(CHARITY.wallet, USDC_MINT));
    expect(give?.accounts[4]).toBe(REFERENCE);
    expect(tx.message.isAccountWritable(keys.indexOf(REFERENCE))).toBe(false);
    expect(tx.message.isAccountSigner(keys.indexOf(REFERENCE))).toBe(false);
    expect(fee?.data.readBigUInt64LE(1)).toBe(150_000n);
    expect(fee?.accounts[2]).toBe(await associatedTokenAddress(FEE_WALLET, USDC_MINT));
    expect(memo?.program).toBe(MEMO_PROGRAM_ID);
    expect(memo?.data.toString("utf8")).toBe(q.memo);
  });

  it("charges no fee and sends no fee transfer when FEE_WALLET is unset", async () => {
    const q = await quoteGive(
      { owner: OWNER, charityId: CHARITY.id, amountUsdc: 3.5 },
      { SOLANA_RPC_URL: "https://rpc.test", APP_REFERENCE: REFERENCE },
      rpcFetch(),
    );
    expect(q.fee.usdc).toBe(0);
    expect(q.totalUsdc).toBe(3.5);
    const { ixs } = decode(q.tx.base64);
    expect(ixs).toHaveLength(2);
    expect(ixs[0]?.data.readBigUInt64LE(1)).toBe(3_500_000n);
  });

  it("drops the fee when the fee wallet has no USDC account, never the charity's amount", async () => {
    const feeAta = await associatedTokenAddress(FEE_WALLET, USDC_MINT);
    const q = await quoteGive(
      { owner: OWNER, charityId: CHARITY.id, amountUsdc: 5 },
      env,
      rpcFetch("100000000", [feeAta]),
    );
    expect(q.fee.usdc).toBe(0);
    expect(decode(q.tx.base64).ixs[0]?.data.readBigUInt64LE(1)).toBe(5_000_000n);
  });

  it("only sends to registry charities, in whole cents, within limits, when covered", async () => {
    const f = rpcFetch();
    await expect(
      quoteGive({ owner: OWNER, charityId: FEE_WALLET, amountUsdc: 5 }, env, f),
    ).rejects.toBeInstanceOf(GiveError);
    await expect(
      quoteGive({ owner: OWNER, charityId: "unknown", amountUsdc: 5 }, env, f),
    ).rejects.toThrow(/from the list/);
    for (const amountUsdc of [0.5, 51, 1.001, Number.NaN, "5"])
      await expect(
        quoteGive({ owner: OWNER, charityId: CHARITY.id, amountUsdc }, env, f),
      ).rejects.toThrow(/whole cents/);
    // 10 USDC plus the 0.15 fee needs 10.15.
    await expect(
      quoteGive({ owner: OWNER, charityId: CHARITY.id, amountUsdc: 10 }, env, rpcFetch("10100000")),
    ).rejects.toThrow(/needs 10.15/);
    const charityAta = await associatedTokenAddress(CHARITY.wallet, USDC_MINT);
    await expect(
      quoteGive(
        { owner: OWNER, charityId: CHARITY.id, amountUsdc: 5 },
        env,
        rpcFetch("100000000", [charityAta]),
      ),
    ).rejects.toThrow(/no USDC account/);
  });
});

describe("gift card receipt", () => {
  const payment = async () => {
    const { buildX402UsdcTransfer } = await import("@long-tail/core");
    return buildX402UsdcTransfer({
      owner: OWNER,
      payTo: CHARITY.wallet,
      feePayer: REFERENCE,
      amount: 5_000_000n,
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 10n,
    });
  };

  it("carries the fee, the reference and a memo bound to the payment's message", async () => {
    const paymentTx = await payment();
    const r = await buildGiftReceipt(
      { owner: OWNER, paymentTx, amount: 5_000_000n, fee: { fee: 250_000n, wallet: FEE_WALLET } },
      env,
      rpcFetch(),
      new CallLog(),
    );
    if (!r) throw new Error("expected a receipt");
    const { keys, ixs } = decode(r.base64);
    expect(keys[0]).toBe(OWNER);
    expect(ixs).toHaveLength(2);
    expect(ixs[0]?.data.readBigUInt64LE(1)).toBe(250_000n);
    expect(ixs[0]?.accounts[4]).toBe(REFERENCE);
    const hash = await messageHash(
      VersionedTransaction.deserialize(Buffer.from(paymentTx, "base64")).message.serialize(),
    );
    expect(ixs[1]?.data.toString("utf8")).toBe(`spend-the-bag gift: 5.00 ${hash}`);
  });

  it("with no fee, still records the purchase via a zero-lamport self transfer", async () => {
    const r = await buildGiftReceipt(
      {
        owner: OWNER,
        paymentTx: await payment(),
        amount: 5_000_000n,
        fee: { fee: 0n, wallet: null },
      },
      { SOLANA_RPC_URL: "https://rpc.test", APP_REFERENCE: REFERENCE },
      rpcFetch(),
      new CallLog(),
    );
    if (!r) throw new Error("expected a receipt");
    const { ixs } = decode(r.base64);
    expect(ixs[0]?.program).toBe(SystemProgram.programId.toBase58());
    expect(ixs[0]?.accounts).toEqual([OWNER, OWNER, REFERENCE]);
    expect(ixs[0]?.data.readBigUInt64LE(4)).toBe(0n);
  });

  it("is skipped when there is neither a fee nor a reference", async () => {
    const r = await buildGiftReceipt(
      {
        owner: OWNER,
        paymentTx: await payment(),
        amount: 5_000_000n,
        fee: { fee: 0n, wallet: null },
      },
      { SOLANA_RPC_URL: "https://rpc.test" },
      rpcFetch(),
      new CallLog(),
    );
    expect(r).toBeNull();
  });
});

describe("SOL donations", () => {
  const SOL_CHARITY = charityById("world-aid-network") as (typeof CHARITIES)[number];
  const envSol = {
    SOLANA_RPC_URL: "https://rpc.test",
    FEE_WALLET,
    APP_REFERENCE: REFERENCE,
    COINGECKO_API_KEY: "k",
  };

  /** RPC + CoinGecko stand-in: wallet holds `sol` lamports and `usdc` base units. */
  function fetchSol(sol = 0, usdc = "0") {
    return (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("token_price"))
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                token_prices: {
                  So11111111111111111111111111111111111111112: "150",
                  [USDC_MINT]: "1",
                },
              },
            },
          }),
        );
      const req = JSON.parse(String(init?.body)) as { method: string };
      const json = (result: unknown) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
      if (req.method === "getLatestBlockhash")
        return json({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 10 } });
      if (req.method === "getBalance") return json({ value: sol });
      if (req.method === "getAccountInfo") return json({ value: { lamports: 1 } });
      if (req.method === "getTokenAccountBalance") return json({ value: { amount: usdc } });
      return new Response("no mock", { status: 404 });
    }) as unknown as typeof fetch;
  }

  it("sends lamports to the charity, the fee in SOL on top, with reference and memo", async () => {
    const lamports = 66_666_666n; // ~10 USDC at $150/SOL, derived server-side
    const q = await quoteGive(
      {
        owner: OWNER,
        charityId: SOL_CHARITY.id,
        amountUsdc: 10,
      },
      envSol,
      fetchSol(200_000_000),
    );
    expect(q.asset).toBe("SOL");
    expect(q.solLamports).toBe("66666666");
    expect(q.amountUsdc).toBe(10);
    // 1.5% of 10 USDC = 0.15 USDC ≈ 0.001 SOL at $150, paid in SOL to the fee wallet.
    expect(q.fee).toEqual({ bps: 150, usdc: 0.15, wallet: FEE_WALLET, paidIn: "SOL" });
    expect(q.memo).toBe(`spend-the-bag give: ${SOL_CHARITY.id} 10.00`);
    const { keys, ixs } = decode(q.tx.base64);
    const [give, fee, memo] = ixs;
    expect(give?.program).toBe(SystemProgram.programId.toBase58());
    expect(give?.data.readBigUInt64LE(4)).toBe(lamports);
    expect(give?.accounts[1]).toBe(SOL_CHARITY.wallet);
    // The reference rides on the transfer so the points ledger can find it.
    expect(give?.accounts).toContain(REFERENCE);
    expect(keys[0]).toBe(OWNER);
    expect(fee?.program).toBe(SystemProgram.programId.toBase58());
    expect(fee?.accounts[1]).toBe(FEE_WALLET);
    expect(fee?.data.readBigUInt64LE(4)).toBe(1_000_000n);
    expect(memo?.program).toBe(MEMO_PROGRAM_ID);
  });

  it("derives the SOL amount itself and rejects a wallet that cannot cover it", async () => {
    // No solLamports in the request: the quote prices 10 USDC at the fresh $150/SOL itself.
    const q = await quoteGive(
      { owner: OWNER, charityId: SOL_CHARITY.id, amountUsdc: 10 },
      envSol,
      fetchSol(200_000_000),
    );
    expect(q.solLamports).toBe("66666666");
    // 0.01 SOL held: below the ~0.0687 SOL the gift plus fee needs.
    await expect(
      quoteGive(
        { owner: OWNER, charityId: SOL_CHARITY.id, amountUsdc: 10 },
        envSol,
        fetchSol(10_000_000),
      ),
    ).rejects.toThrow(/Plan again/);
  });
});
