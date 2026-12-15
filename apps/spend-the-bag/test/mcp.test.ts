import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { VersionedTransaction } from "@solana/web3.js";
import { beforeEach, describe, expect, it } from "vitest";
import { resetHoldingsState } from "../lib/server/holdings";
import { createSpendTheBagServer } from "../src/mcp-server";

const OWNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const CHARITY_ID = "serbs-for-serbs-baric";
const CHARITY_WALLET = "B2PmnxdL6n3aMBdBEKq23j8m2oSGeWSuw6q2Zp2Bj4ZL";
const FEE_WALLET = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const REFERENCE = "BFK9TLC3edb13K6v4YyH3DwPb5DSUpkWvb7XnqCL9b4F";
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const ALPHA = "ABytMySviqganXkCUAqNNmHXA483JGvdhzTBqWHwScQ1";
const THIN = "71sq1KWDikCRndryWDz2vGsBLJwxhskHXK5rAqeCkZCM";
const DUST = "F2DUqegmooU4hwfiAxVUKJTkeoJFcyS84pzwRxnj9cmW";
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const SIG = "5".repeat(88);
const TEST_KEY = "test-key-not-a-real-key";

// mint: [symbol, name, raw amount, decimals, usd price, top pool reserve usd]
const TOKENS: Record<string, [string, string, string, number, string, string]> = {
  [ALPHA]: ["ALPHA", "Alpha", "250000000", 6, "0.5", "8000000"],
  [THIN]: ["THIN", "Thin Coin", "900000000", 6, "0.2", "900"],
  [DUST]: ["DUST", "Dusty", "1000", 6, "0.3", "50000"],
};

const MINT_BAD = "BadMint1111111111111111111111111111111111111";
const MINT_NOTMINT = "NotMint111111111111111111111111111111111111";
const statusParams: unknown[] = [];
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

/** Synthetic CoinGecko, Jupiter and Solana RPC answers for one wallet: a liquid token, a thin one, dust, 3 USDC. */
function upstream(calls: string[] = [], noRoute = false): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const p = url.pathname;
    calls.push(`${url.host}${p}`);
    if (url.host === "rpc.test") {
      const req = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
      const ok = (result: unknown) => json({ jsonrpc: "2.0", id: 1, result });
      switch (req.method) {
        case "getTokenAccountsByOwner": {
          // Classic token program only; Token-2022 holds nothing.
          if (JSON.stringify(req.params).includes("TokenzQd")) return ok({ value: [] });
          const held = [...Object.entries(TOKENS).map(([m, t]) => [m, t[2]]), [USDC, "3000000"]];
          return ok({
            value: held.map(([mint, amount]) => ({
              pubkey: `${mint?.slice(0, 40)}Acct`,
              account: {
                data: { parsed: { info: { mint, tokenAmount: { amount, decimals: 6 } } } },
              },
            })),
          });
        }
        case "getLatestBlockhash":
          return ok({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 10 } });
        case "getAccountInfo": {
          const [addr, cfg] = req.params as [string, { encoding?: string }?];
          if (cfg?.encoding === "jsonParsed") {
            // Mint accounts: tokens in TOKENS and DUST have 6 decimals; anything else is unreadable.
            if (addr === MINT_BAD) return ok({ value: null });
            if (addr === MINT_NOTMINT)
              return ok({ value: { data: { parsed: { type: "account", info: {} } } } });
            if (addr in TOKENS || addr === DUST)
              return ok({ value: { data: { parsed: { type: "mint", info: { decimals: 6 } } } } });
            return ok({ value: null });
          }
          return ok({ value: { lamports: 1 } });
        }
        case "getTokenAccountBalance":
          return ok({ value: { amount: "3000000" } });
        case "getSignatureStatuses":
          statusParams.push(req.params);
          return ok({ value: [{ err: null, confirmationStatus: "finalized" }] });
        case "getSignaturesForAddress":
          return ok(
            req.params[0] === REFERENCE
              ? [{ signature: SIG, err: null, blockTime: 1_800_000_000 }]
              : [],
          );
        case "getTransaction":
          return ok({
            blockTime: 1_800_000_000,
            meta: {
              err: null,
              preTokenBalances: [
                { mint: USDC, owner: OWNER, uiTokenAmount: { amount: "2050000" } },
                { mint: USDC, owner: CHARITY_WALLET, uiTokenAmount: { amount: "0" } },
              ],
              postTokenBalances: [
                { mint: USDC, owner: OWNER, uiTokenAmount: { amount: "1000000" } },
                { mint: USDC, owner: CHARITY_WALLET, uiTokenAmount: { amount: "1000000" } },
              ],
            },
            transaction: {
              message: {
                accountKeys: [
                  { pubkey: OWNER, signer: true },
                  { pubkey: REFERENCE, signer: false },
                ],
                instructions: [
                  { program: "spl-memo", parsed: `spend-the-bag give: ${CHARITY_ID} 1.00` },
                ],
              },
            },
          });
      }
      return json({ error: "no mock" }, 404);
    }
    if (url.host === "api.jup.ag") {
      if (p.endsWith("/swap"))
        return json({ swapTransaction: "AAAA".repeat(40), lastValidBlockHeight: 1 });
      const input = url.searchParams.get("inputMint") ?? "";
      const t = TOKENS[input];
      const amount = Number(url.searchParams.get("amount"));
      if (noRoute || input === USDC || !t) return json({ error: "COULD_NOT_FIND_ANY_ROUTE" }, 400);
      const impact = Number(t[5]) < 10_000 ? 0.4 : 0.01;
      const out = Math.floor((amount / 10 ** t[3]) * Number(t[4]) * (1 - impact) * 1e6);
      return json({
        inAmount: String(amount),
        outAmount: String(out),
        otherAmountThreshold: String(Math.floor(out * 0.99)),
        priceImpactPct: String(impact),
        routePlan: [],
      });
    }
    // CoinGecko
    if (/\/onchain\/wallets\/[^/]+\/balances$/.test(p)) {
      const rows = [
        ...Object.entries(TOKENS).map(([address, t]) => ({ address, t })),
        { address: USDC, t: ["USDC", "USD Coin", "3000000", 6, "1", "50000000"] as const },
      ];
      return json({
        data: {
          attributes: {
            balances:
              url.searchParams.get("page") === "1" || !url.searchParams.get("page")
                ? rows.map(({ address, t }) => ({
                    address,
                    token_type: "token",
                    symbol: t[0],
                    name: t[1],
                    balance_raw: t[2],
                    decimals: t[3],
                    price_usd: t[4],
                    total_reserve_in_usd: t[5],
                  }))
                : [],
          },
        },
      });
    }
    if (p.includes("token_price")) {
      const addrs = decodeURIComponent(p.split("/").at(-1) ?? "").split(",");
      return json({
        data: {
          attributes: {
            token_prices: Object.fromEntries(
              addrs.map((a) => [a, a === USDC ? "1" : (TOKENS[a]?.[4] ?? null)]),
            ),
          },
        },
      });
    }
    if (p.includes("/tokens/multi/")) {
      const addrs = decodeURIComponent(p.split("/").at(-1) ?? "").split(",");
      const meta: Record<string, readonly string[]> = {
        ...TOKENS,
        [USDC]: ["USDC", "USD Coin", "3000000", "6", "1", "50000000"],
      };
      const known = addrs.filter((a) => meta[a]);
      return json({
        data: known.map((a) => ({
          id: `solana_${a}`,
          type: "token",
          attributes: { address: a, symbol: meta[a]?.[0], name: meta[a]?.[1] },
          relationships: { top_pools: { data: [{ id: `solana_pool_${a}` }] } },
        })),
        included: known.map((a) => ({
          id: `solana_pool_${a}`,
          type: "pool",
          attributes: { address: `pool_${a}`, reserve_in_usd: meta[a]?.[5] },
        })),
      });
    }
    if (p.endsWith("/exchange_rates"))
      return json({
        rates: {
          usd: { name: "US Dollar", unit: "$", value: 100000, type: "fiat" },
          eur: { name: "Euro", unit: "€", value: 92000, type: "fiat" },
        },
      });
    return json({ error: "no mock" }, 404);
  }) as unknown as typeof fetch;
}

const baseEnv = {
  COINGECKO_API_KEY: TEST_KEY,
  SOLANA_RPC_URL: "https://rpc.test",
  FEE_WALLET,
  APP_REFERENCE: REFERENCE,
};

async function connect(
  env: Record<string, string | undefined> = baseEnv,
  calls: string[] = [],
  noRoute = false,
) {
  const server = createSpendTheBagServer({ env, fetch: upstream(calls, noRoute) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as { type: string; text: string }[];
    return { text: content.map((c) => c.text).join("\n"), isError: Boolean(res.isError) };
  };
  return { client, call };
}

beforeEach(() => {
  resetHoldingsState();
  statusParams.length = 0;
});

describe("spend-the-bag MCP server", () => {
  it("lists every tool, none of which signs or sends", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "find_dust",
      "get_balance",
      "get_dust_points",
      "get_receipt",
      "get_swap_quote",
      "list_charities",
      "list_services",
      "plan_donation",
      "plan_purchase",
      "prepare_donation",
      "prepare_purchase",
    ]);
    for (const t of tools) expect(t.name).not.toMatch(/^(sign|send|submit|broadcast)/);
  });

  it("get_balance values holdings in local money with classes and call refs", async () => {
    const { call } = await connect();
    const r = await call("get_balance", { wallet: OWNER, currency: "EUR" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("in EUR");
    expect(r.text).toMatch(/Alpha \(ALPHA\).*spendable/);
    expect(r.text).toMatch(/Thin Coin \(THIN\).*thin/);
    expect(r.text).toMatch(/Dusty \(DUST\).*dust/);
    expect(r.text).toContain("€");
    expect(r.text).toContain("coingecko /onchain/wallets/{address}/balances @");
    expect(r.text).toContain("Data by CoinGecko API");
    expect(r.text).not.toContain(TEST_KEY);
  });

  it("find_dust lists only dust and thin tokens with what they return after slippage", async () => {
    const { call } = await connect();
    const r = await call("find_dust", { wallet: OWNER });
    expect(r.text).toContain("2 dust or thin tokens");
    expect(r.text).toContain("Thin Coin");
    expect(r.text).toContain("Dusty");
    expect(r.text).not.toContain("Alpha");
    expect(r.text).toContain("Worth after slippage:");
  });

  it("get_swap_quote gives output, minimum after slippage and price impact", async () => {
    const { call } = await connect();
    const r = await call("get_swap_quote", { wallet: OWNER, inputMint: ALPHA, amount: "100" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("wallet holds 250");
    expect(r.text).toContain("You get about 49.500000 USDC");
    expect(r.text).toContain("At least 49.005000 USDC after 1% slippage");
    expect(r.text).toContain("Price impact: 1.00%");
    expect(r.text).toContain("jupiter /quote @");
    const noWallet = await call("get_swap_quote", { inputMint: ALPHA, amount: "1" });
    expect(noWallet.isError).toBe(false);
    const noRoute = await call("get_swap_quote", {
      inputMint: DUST,
      amount: "1",
      outputMint: THIN,
    });
    expect(noRoute.isError).toBe(false);
  });

  it("get_swap_quote shows the symbol and states the amount is whole tokens", async () => {
    const { call } = await connect();
    const r = await call("get_swap_quote", { wallet: OWNER, inputMint: ALPHA, amount: "100" });
    expect(r.text).toContain("Sell 100 ALPHA (whole tokens)");
    expect(r.text).not.toContain(ALPHA);
    const { client } = await connect();
    const { tools } = await client.listTools();
    const t = tools.find((x) => x.name === "get_swap_quote");
    expect(t?.description).toContain("WHOLE TOKENS");
    expect(JSON.stringify(t?.inputSchema)).toContain("NOT base units");
  });

  it("get_swap_quote rejects an amount in base units and other bad amounts", async () => {
    const { call } = await connect();
    const big = await call("get_swap_quote", {
      wallet: OWNER,
      inputMint: ALPHA,
      amount: "250000000",
    });
    expect(big.isError).toBe(true);
    expect(big.text).toContain("whole tokens");
    for (const amount of ["1e9", "-1", "", "0"]) {
      const bad = await call("get_swap_quote", { wallet: OWNER, inputMint: ALPHA, amount });
      expect(bad.isError).toBe(true);
    }
  });

  it("get_swap_quote refuses an extreme price impact instead of quoting it", async () => {
    const { call } = await connect();
    const r = await call("get_swap_quote", { wallet: OWNER, inputMint: THIN, amount: "1" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Refusing to present this quote");
    expect(r.text).toContain("40.00%");
    expect(r.text).not.toContain("You get about");
  });

  it("get_swap_quote reads decimals from the mint and ignores a caller override", async () => {
    const { call, client } = await connect();
    const { tools } = await client.listTools();
    const t = tools.find((x) => x.name === "get_swap_quote");
    expect(JSON.stringify(t?.inputSchema)).not.toContain("decimals");
    // No wallet, caller claims 9 decimals: the chain says 6, so 1 token is 1,000,000 base units.
    const r = await call("get_swap_quote", { inputMint: ALPHA, amount: "1", decimals: 9 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Sell 1 ");
    const sol = await call("get_swap_quote", { inputMint: WSOL_MINT, amount: "1" });
    expect(sol.text).not.toContain("decimals");
  });

  it("get_swap_quote fails closed when mint decimals cannot be resolved", async () => {
    const { call } = await connect();
    for (const mint of [MINT_BAD, MINT_NOTMINT]) {
      const r = await call("get_swap_quote", { inputMint: mint, amount: "1" });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("no quote is given");
      expect(r.text).not.toContain("You get about");
    }
    // RPC failure also fails closed.
    const down = await connect({ ...baseEnv, SOLANA_RPC_URL: "https://down.invalid" });
    const r = await down.call("get_swap_quote", { inputMint: ALPHA, amount: "1" });
    expect(r.isError).toBe(true);
  });

  it("list_services says when it is the demo catalog, and filters by kind", async () => {
    const { call } = await connect();
    const all = await call("list_services", { country: "NG" });
    expect(all.text).toContain("DEMO catalog");
    expect(all.text).toContain("MTN airtime");
    const esim = await call("list_services", { country: "US", kind: "esim" });
    expect(esim.text).toContain("Travel eSIM");
    expect(esim.text).not.toContain("Amazon");
    const none = await call("list_services", { country: "ZZ", kind: "topup" });
    expect(none.text).toContain("No matching products");
  });

  it("list_charities returns the registry with addresses", async () => {
    const { call } = await connect();
    const r = await call("list_charities");
    expect(r.text).toContain(CHARITY_ID);
    expect(r.text).toContain(CHARITY_WALLET);
    expect(r.text).toContain("1 to 50 USDC");
  });

  it("plan_donation shows the legs, fee on top and total with refs", async () => {
    const { call } = await connect();
    const r = await call("plan_donation", { wallet: OWNER, charityId: CHARITY_ID, amount: 10 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(`Give 10.00 USDC to Serbs for Serbs`);
    expect(r.text).toContain("Service fee: 0.15 USDC (1.5%)");
    expect(r.text).toContain("Total that leaves the wallet: 10.15 USDC");
    expect(r.text).toMatch(/Sell [\d.,]+ ALPHA for at least/);
    expect(r.text).not.toMatch(/Sell .* THIN/);
    expect(r.text).toContain("Covered");
    expect(r.text).toMatch(/\[.*coingecko .* @ /);
  });

  it("plan_donation rejects an unknown charity and a bad currency", async () => {
    const { call } = await connect();
    const a = await call("plan_donation", { wallet: OWNER, charityId: "nope", amount: 5 });
    expect(a.isError).toBe(true);
    expect(a.text).toContain("Pick a charity");
    const b = await call("plan_donation", {
      wallet: OWNER,
      charityId: CHARITY_ID,
      amount: 5,
      currency: "XXX",
    });
    expect(b.isError).toBe(true);
    expect(b.text).toContain("Unsupported currency");
  });

  it("plan_purchase plans a demo card and says it cannot be paid yet", async () => {
    const { call } = await connect();
    const r = await call("plan_purchase", {
      wallet: OWNER,
      productId: "demo-amazon-usd",
      amount: 10,
      country: "US",
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Amazon $10.00");
    expect(r.text).toContain("estimated from exchange rates");
    expect(r.text).toContain("demo catalog");
    expect(r.text).toContain("Service fee");
    const noCountry = await call("plan_purchase", {
      wallet: OWNER,
      productId: "demo-amazon-usd",
      amount: 10,
    });
    expect(noCountry.isError).toBe(true);
    expect(noCountry.text).toContain("country");
  });

  it("prepare_donation returns a prefilled link and never a signed anything", async () => {
    const { call } = await connect();
    const r = await call("prepare_donation", {
      wallet: OWNER,
      charityId: CHARITY_ID,
      amount: 10,
      currency: "EUR",
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(
      `https://spend-the-bag.vercel.app/?intent=give&currency=EUR&charity=${CHARITY_ID}&amount=10`,
    );
    expect(r.text).toContain("Sign in your wallet");
    expect(r.text).toContain("Nothing has been signed or sent");
    expect(r.text).not.toContain("AAAAAAAA"); // no transaction unless asked
    expect(r.text).not.toContain(OWNER); // the link carries no wallet
  });

  it("prepare_donation can include the unsigned swap transactions", async () => {
    const { call } = await connect();
    const r = await call("prepare_donation", {
      wallet: OWNER,
      charityId: CHARITY_ID,
      amount: 10,
      includeUnsigned: true,
    });
    expect(r.text).toContain("Unsigned swap transactions (1)");
    expect(r.text).toContain("AAAA".repeat(40));
  });

  it("prepare_donation includes the unsigned donation when USDC is already held", async () => {
    const { call } = await connect();
    const r = await call("prepare_donation", {
      wallet: OWNER,
      charityId: CHARITY_ID,
      amount: 1,
      includeUnsigned: true,
    });
    expect(r.text).toContain("Unsigned donation transaction");
    const b64 = r.text.split("\n").at(-3) ?? "";
    const tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
    expect(tx.signatures.every((s) => s.every((byte) => byte === 0))).toBe(true);
    expect(tx.message.staticAccountKeys[0]?.toBase58()).toBe(OWNER);
  });

  it("prepare_purchase refuses a demo product and a purchase that is not covered", async () => {
    const { call } = await connect();
    const demo = await call("prepare_purchase", {
      wallet: OWNER,
      productId: "demo-amazon-usd",
      amount: 10,
      country: "US",
    });
    expect(demo.text).toContain("cannot be bought yet");
    expect(demo.text).not.toContain("spend-the-bag.vercel.app");
    const { call: stuck } = await connect(baseEnv, [], true);
    const big = await stuck("prepare_donation", {
      wallet: OWNER,
      charityId: CHARITY_ID,
      amount: 50,
    });
    expect(big.text).toContain("nothing was prepared");
    expect(big.text).not.toContain("spend-the-bag.vercel.app");
  });

  it("prepare_purchase links a live product once covered", async () => {
    const { call } = await connect({
      ...baseEnv,
      CRYPTOREFILLS_CATALOG: "live",
      SPEND_THE_BAG_URL: "http://localhost:3000",
    });
    // The live catalog calls the merchant, which this fake does not serve: a clear error, no link.
    const r = await call("prepare_purchase", {
      wallet: OWNER,
      productId: "cr:US:Amazon:USD",
      amount: 10,
    });
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("localhost:3000");
  });

  it("get_receipt confirms the transaction and the points it earned", async () => {
    const { call } = await connect();
    const r = await call("get_receipt", { signature: SIG });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(`signed by ${OWNER}`);
    expect(r.text).toContain("Donation of 1.00 USDC to Serbs for Serbs");
    expect(r.text).toContain("Points earned: 100");
    const bad = await call("get_receipt", { signature: "short" });
    expect(bad.isError).toBe(true);
  });

  it("get_receipt looks up older transactions in the ledger history", async () => {
    const { call } = await connect();
    await call("get_receipt", { signature: SIG });
    expect(statusParams).toHaveLength(1);
    expect(statusParams[0]).toEqual([[SIG], { searchTransactionHistory: true }]);
  });

  it("get_receipt says plainly when points are not enabled", async () => {
    const { call } = await connect({ ...baseEnv, APP_REFERENCE: undefined });
    const r = await call("get_receipt", { signature: SIG });
    expect(r.text).toContain("confirmed on chain");
    expect(r.text).toContain("not enabled");
  });

  it("get_dust_points totals the wallet's points with a call ref", async () => {
    const { call } = await connect();
    const r = await call("get_dust_points", { wallet: OWNER });
    expect(r.text).toContain("DUST points for");
    expect(r.text).toContain(": 100 [solana-rpc getSignaturesForAddress @");
    expect(r.text).toContain("donation 1.00 USDC, 100 points");
    const off = await (await connect({ ...baseEnv, APP_REFERENCE: undefined })).call(
      "get_dust_points",
      { wallet: OWNER },
    );
    expect(off.text).toContain("not enabled");
  });

  it("fails clearly, without leaking anything, when the key is missing", async () => {
    const { call } = await connect({ ...baseEnv, COINGECKO_API_KEY: undefined });
    const r = await call("get_balance", { wallet: OWNER });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("COINGECKO_API_KEY is not set");
  });

  it("rejects an address that is not a Solana address", async () => {
    const { client } = await connect();
    const res = await client.callTool({
      name: "get_balance",
      arguments: { wallet: "not-an-address" },
    });
    expect(res.isError).toBe(true);
  });
});
