import { associatedTokenAddress, isFigure, USDC_MINT } from "@long-tail/core";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { MAX_GIFT_MEMO, messageHash, parseMemo } from "../lib/ledger";
import { groupCatalog, liveCatalog, parseProductId } from "../lib/server/catalog-live";
import {
  CryptorefillsError,
  CryptorefillsMcpClient,
  normaliseStatus,
  parseCreated,
  usdcUnits,
} from "../lib/server/cryptorefills-mcp";
import { unsealOrderToken } from "../lib/server/gift-seal";
import { inspectPayment, orderStatus, PayError, payOrder, quoteOrder } from "../lib/server/pay";

const OWNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const PAY_TO = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const REFERENCE = "BFK9TLC3edb13K6v4YyH3DwPb5DSUpkWvb7XnqCL9b4F";
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const ORDER_ID = "3f0e4c1a-2b5d-4e6f-8a9b-0c1d2e3f4a5b";
const TOKEN = "secret-order-token-abc";
const EMAIL = "a@b.co";

const rpcResult = (id: unknown, payload: unknown) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    result: {
      structuredContent: { result: payload },
      content: [
        { type: "text", text: "OK" },
        { type: "text", text: JSON.stringify({ result: payload }) },
      ],
    },
  });

const STEAM = {
  brand: "Steam",
  family: "Steam",
  kind: "giftcard",
  category: "games",
  is_out_of_stock: false,
  products: [
    {
      product_id: "p10",
      is_dynamic: false,
      denomination: "10 USD",
      coin: "USDC",
      coin_amount: "10.2",
      face_value: { currency_code: "USD", amount: { type: "fixed", price: "10" } },
    },
    {
      product_id: "p5",
      is_dynamic: false,
      denomination: "5 USD",
      coin: "USDC",
      coin_amount: "5.1",
      face_value: { currency_code: "USD", amount: { type: "fixed", price: "5" } },
    },
  ],
};
const AMAZON = {
  brand: "Amazon.com",
  kind: "giftcard",
  category: "e-commerce",
  is_out_of_stock: false,
  products: [
    {
      product_id: "r1",
      is_dynamic: true,
      range: { min: 5, max: 500, currency: "USD", step_size: 1 },
      face_value: { currency_code: "USD", amount: { type: "range", min: "5.00", max: "500.00" } },
    },
  ],
};

interface Opts {
  validate?: unknown;
  created?: unknown;
  status?: unknown;
  usdcRaw?: string;
  lamports?: number;
  /** getAccountInfo of the order's wallet address (jsonParsed). */
  walletInfo?: unknown;
  /** Whether the derived USDC account of the wallet address exists. */
  ataExists?: boolean;
  sse?: boolean;
}

/** Mock Cryptorefills MCP server plus Solana RPC. Records every MCP call's tool and arguments. */
function upstream(
  o: Opts = {},
  seen: { tool: string; args: Record<string, unknown>; ua?: string }[] = [],
) {
  return (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (u.endsWith("/mcp/http")) {
      const { name, arguments: args } = body.params;
      seen.push({
        tool: name,
        args,
        ua: new Headers(init?.headers).get("user-agent") ?? undefined,
      });
      const payload =
        name === "listProductsForCountry"
          ? [args.brand_name === "Amazon.com" ? AMAZON : STEAM]
          : name === "getProductPrice"
            ? { product_id: "r1", is_dynamic: true, coin: "USDC", coin_amount: "25.93" }
            : name === "validateOrder"
              ? (o.validate ?? { coin: "USDC", coin_amount: "5.00", problems: [] })
              : name === "createOrder"
                ? (o.created ?? {
                    order_id: ORDER_ID,
                    order_token: TOKEN,
                    wallet_address: PAY_TO,
                    coin_amount: "5.00",
                    coin: "USDC",
                    payment_state: "WalletCreated",
                    order_state: "WaitingForPayment",
                  })
                : name === "getOrderStatus"
                  ? o.status
                  : { status: "error", error: `Unknown tool: ${name}` };
      const text = rpcResult(body.id, payload);
      return new Response(o.sse ? `event: message\ndata: ${text}\n\n` : text, { status: 200 });
    }
    const json = (result: unknown) => new Response(JSON.stringify({ result }));
    const params = body.params ?? [];
    switch (body.method) {
      case "getTokenAccountBalance":
        return json({ value: { amount: o.usdcRaw ?? "50000000", decimals: 6 } });
      case "getBalance":
        return json({ value: o.lamports ?? 1_000_000_000 });
      case "getAccountInfo":
        if (params[0] === PAY_TO) return json({ value: o.walletInfo ?? null });
        return json({ value: o.ataExists === false ? null : { lamports: 1 } });
      case "getLatestBlockhash":
        return json({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 10 } });
      case "sendTransaction":
        return json("sig");
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

describe("Cryptorefills MCP client", () => {
  it("sends the required agent header and reads JSON and SSE answers", async () => {
    const seen: { tool: string; args: Record<string, unknown>; ua?: string }[] = [];
    for (const sse of [false, true]) {
      const c = new CryptorefillsMcpClient({ fetch: upstream({ sse }, seen) });
      const { brands, callId } = await c.products("us", "Steam");
      expect(brands[0]?.brand).toBe("Steam");
      expect(c.log.toJSON().find((e) => e.id === callId)).toMatchObject({
        source: "cryptorefills",
        endpoint: "mcp:listProductsForCountry",
        params: { country_code: "US", brand_name: "Steam" },
      });
    }
    expect(seen.every((s) => s.ua === "Cryptorefills-MCP/1.0")).toBe(true);
    expect(seen[0]?.args).toEqual({ country_code: "US", brand_name: "Steam", coin: "USDC" });
  });

  it("throws on JSON-RPC errors, isError results, error payloads and HTTP errors", async () => {
    const answer = (body: string, status = 200) =>
      new CryptorefillsMcpClient({
        fetch: (async () => new Response(body, { status })) as unknown as typeof fetch,
      });
    await expect(
      answer(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad" } }),
      ).brands("US"),
    ).rejects.toThrow(/refused: bad/);
    await expect(
      answer(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { isError: true, content: [{ type: "text", text: "nope" }] },
        }),
      ).brands("US"),
    ).rejects.toThrow(/refused: nope/);
    await expect(
      answer(rpcResult(1, { status: "error", error: "order_id must be the order's UUID" })).status(
        "x",
        "y",
      ),
    ).rejects.toThrow(/order's UUID/);
    await expect(answer("blocked", 403).brands("US")).rejects.toBeInstanceOf(CryptorefillsError);
    await expect(answer("not json").brands("US")).rejects.toThrow(/unreadable/);
    // Falls back to the text block when there is no structured content.
    const fallback = answer(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            { type: "text", text: "OK" },
            { type: "text", text: JSON.stringify({ result: { categories: [] } }) },
          ],
        },
      }),
    );
    expect(await fallback.brands("US")).toEqual([]);
  });

  it("flattens brands across categories, once each", async () => {
    const c = new CryptorefillsMcpClient({
      fetch: (async () =>
        new Response(
          rpcResult(1, {
            categories: [
              {
                kind: "giftcard",
                category: "games",
                brands: [{ brand: "Steam", kind: "giftcard" }],
              },
              {
                kind: "giftcard",
                category: "entertainment",
                brands: [
                  { brand: "Steam", kind: "giftcard" },
                  { brand: "Gone", is_out_of_stock: true },
                ],
              },
            ],
          }),
        )) as unknown as typeof fetch,
    });
    const brands = await c.brands("US");
    expect(brands.map((b) => b.brand)).toEqual(["Steam", "Gone"]);
    expect(brands[1]?.is_out_of_stock).toBe(true);
  });

  it("reads a created order wherever its payment fields sit, and rejects incomplete ones", () => {
    expect(
      parseCreated({
        order_id: ORDER_ID,
        order_token: TOKEN,
        payment: { wallet_address: PAY_TO, coin_amount: "11.26", coin: "USDC", network: "Solana" },
        expires_at: "2026-12-15T02:00:00Z",
      }),
    ).toEqual({
      orderId: ORDER_ID,
      orderToken: TOKEN,
      walletAddress: PAY_TO,
      coinAmount: "11.26",
      expiresAt: Date.parse("2026-12-15T02:00:00Z"),
    });
    expect(() =>
      parseCreated({ order_id: ORDER_ID, order_token: TOKEN, coin_amount: "1" }),
    ).toThrow(/no Solana payment address/);
    expect(() =>
      parseCreated({ order_id: ORDER_ID, wallet_address: PAY_TO, coin_amount: "1" }),
    ).toThrow(/no usable order/);
    expect(() =>
      parseCreated({
        order_id: ORDER_ID,
        order_token: TOKEN,
        wallet_address: PAY_TO,
        coin_amount: "1",
        network: "Morph",
      }),
    ).toThrow(/not payable on Solana/);
  });

  it("parses USDC amounts exactly", () => {
    expect(usdcUnits("11.26")).toBe(11_260_000n);
    expect(usdcUnits("5")).toBe(5_000_000n);
    expect(usdcUnits("0.1234560")).toBe(123_456n);
    expect(usdcUnits("1.0000001")).toBeNull();
    expect(usdcUnits("-1")).toBeNull();
    expect(usdcUnits(undefined)).toBeNull();
  });
});

describe("live catalog grouping", () => {
  it("groups fixed products with sourced prices and offers presets for a range", () => {
    const products = groupCatalog("US", [STEAM, AMAZON], {
      callId: "c1",
      at: "2026-12-15T00:00:00Z",
    });
    const steam = products.find((p) => p.brand === "Steam");
    expect(steam?.options.map((o) => o.value)).toEqual([5, 10]);
    expect(steam?.options[1]).toMatchObject({
      providerId: "p10",
      denomination: "10 USD",
      priceUsdc: 10.2,
      priceRef: { callId: "c1", source: "cryptorefills", endpoint: "mcp:listProductsForCountry" },
    });
    const amazon = products.find((p) => p.brand === "Amazon.com");
    expect(amazon?.options.map((o) => o.value)).toEqual([5, 10, 25, 50]);
    expect(amazon?.options.every((o) => o.sendValue && o.priceUsdc === undefined)).toBe(true);
    expect(parseProductId(steam?.id ?? "")).toEqual({
      country: "US",
      brand: "Steam",
      currency: "USD",
    });
  });

  it("skips out-of-stock brands and phone top-ups", () => {
    expect(groupCatalog("US", [{ ...STEAM, is_out_of_stock: true }])).toEqual([]);
    expect(
      groupCatalog("US", [{ ...STEAM, kind: "mobile_recharge", category: "mobile_talk_time" }]),
    ).toEqual([]);
    expect(
      groupCatalog("US", [{ ...STEAM, kind: "mobile_recharge", category: "e-sim" }])[0]?.kind,
    ).toBe("esim");
  });

  it("prices a range face value with a sourced call", async () => {
    const p = await liveCatalog({ fetch: upstream() }).price?.("US", "cr:US:Amazon.com:USD", 25);
    expect(p?.priceUsdc).toBe(25.93);
    expect(p?.priceRef).toMatchObject({ source: "cryptorefills", endpoint: "mcp:getProductPrice" });
  });
});

const liveEnv = { CRYPTOREFILLS_CATALOG: "live", SOLANA_RPC_URL: "https://rpc.test" };
const order = (planUsdc: number, value = 5, productId = "cr:US:Steam:USD") => ({
  owner: OWNER,
  country: "US",
  productId,
  value,
  email: EMAIL,
  planUsdc,
});

describe("order flow", () => {
  it("validates, creates the order and builds the user's own USDC payment", async () => {
    const seen: { tool: string; args: Record<string, unknown> }[] = [];
    const q = await quoteOrder(order(5.1), liveEnv, upstream({}, seen));
    expect(isFigure(q.amountUsdc) && q.amountUsdc.value).toBe(5);
    expect(q.amountUsdc.sources[0]).toMatchObject({
      source: "cryptorefills",
      endpoint: "mcp:createOrder",
    });
    expect(q).toMatchObject({ orderId: ORDER_ID, orderToken: TOKEN, payTo: PAY_TO });
    const delivery = {
      denomination: "5 USD",
      brand_name: "Steam",
      beneficiary_account: EMAIL,
      country_code: "US",
    };
    const payment = { type: "via", payment_via: "USER_WALLET", coin: "USDC", network: "Solana" };
    expect(seen.map((s) => s.tool)).toEqual([
      "listProductsForCountry",
      "validateOrder",
      "createOrder",
    ]);
    expect(seen[1]?.args).toEqual({ body: { payment, deliveries: [delivery] } });
    expect(seen[2]?.args).toEqual({
      body: {
        payment,
        deliveries: [delivery],
        user: { email: EMAIL },
        lang: "en",
        refund_wallet_address: OWNER,
      },
    });
    // The wallet pays the fee; the USDC goes to the order address's existing USDC account.
    const check = inspectPayment(q.tx.base64, OWNER);
    expect(check.amount).toBe(5_000_000n);
    expect(check.destination).toBe(await associatedTokenAddress(PAY_TO, USDC_MINT));
    expect(check.signature).toBeNull();
    expect(q.opensAccount).toBe(false);
    // Neither the email nor the order token lands in the call log.
    const log = JSON.stringify(q.callLog);
    expect(log).not.toContain(EMAIL);
    expect(log).not.toContain(TOKEN);
  });

  it("orders a range product by value and opens the destination account when missing", async () => {
    const seen: { tool: string; args: Record<string, unknown> }[] = [];
    const q = await quoteOrder(
      order(25.93, 25, "cr:US:Amazon.com:USD"),
      liveEnv,
      upstream(
        {
          validate: { coin: "USDC", coin_amount: "25.93", problems: [] },
          created: {
            order: { order_id: ORDER_ID, order_token: TOKEN },
            payment: { wallet_address: PAY_TO, coin_amount: "25.93" },
          },
          ataExists: false,
        },
        seen,
      ),
    );
    const body = seen.find((s) => s.tool === "validateOrder")?.args.body as {
      deliveries: Record<string, unknown>[];
    };
    expect(body.deliveries[0]).toMatchObject({ denomination: "range", product_value: "25" });
    expect(q.opensAccount).toBe(true);
    const tx = VersionedTransaction.deserialize(Buffer.from(q.tx.base64, "base64"));
    const programs = tx.message.compiledInstructions.map((ix) =>
      tx.message.staticAccountKeys[ix.programIdIndex]?.toBase58(),
    );
    expect(programs).toContain("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    expect(inspectPayment(q.tx.base64, OWNER).amount).toBe(25_930_000n);
    // Without the SOL for the new account's rent, nothing is built.
    await expect(
      quoteOrder(
        order(25.93, 25, "cr:US:Amazon.com:USD"),
        liveEnv,
        upstream({
          validate: { coin: "USDC", coin_amount: "25.93", problems: [] },
          created: {
            order_id: ORDER_ID,
            order_token: TOKEN,
            wallet_address: PAY_TO,
            coin_amount: "25.93",
          },
          ataExists: false,
          lamports: 100_000,
        }),
      ),
    ).rejects.toThrow(/network fee .* SOL/);
  });

  it("pays a USDC token account directly", async () => {
    const q = await quoteOrder(
      order(5.1),
      liveEnv,
      upstream({
        walletInfo: {
          owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
          data: { parsed: { type: "account", info: { mint: USDC_MINT } } },
        },
      }),
    );
    expect(inspectPayment(q.tx.base64, OWNER).destination).toBe(PAY_TO);
    await expect(
      quoteOrder(
        order(5.1),
        liveEnv,
        upstream({
          walletInfo: {
            owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
            data: { parsed: { type: "account", info: { mint: OWNER } } },
          },
        }),
      ),
    ).rejects.toThrow(/not a USDC account/);
  });

  it("stops on validation problems before creating anything", async () => {
    const seen: { tool: string; args: Record<string, unknown> }[] = [];
    await expect(
      quoteOrder(
        order(5.1),
        liveEnv,
        upstream(
          {
            validate: {
              coin: "USDC",
              coin_amount: "0",
              problems: [{ problem: "NOT_AVAILABLE_PRODUCT" }],
            },
          },
          seen,
        ),
      ),
    ).rejects.toThrow(/NOT_AVAILABLE_PRODUCT/);
    expect(seen.some((s) => s.tool === "createOrder")).toBe(false);
  });

  it("holds the provider's amount to the accepted plan within 2%, before and after creating", async () => {
    const at = (validate: string, created = validate) =>
      upstream({
        validate: { coin: "USDC", coin_amount: validate, problems: [] },
        created: {
          order_id: ORDER_ID,
          order_token: TOKEN,
          wallet_address: PAY_TO,
          coin_amount: created,
        },
      });
    await expect(quoteOrder(order(10), liveEnv, at("11"))).rejects.toThrow(
      /more than 2% above the 10.00/,
    );
    expect((await quoteOrder(order(10), liveEnv, at("10.2"))).amountUsdc.value).toBe(10.2);
    await expect(quoteOrder(order(10), liveEnv, at("10.200001"))).rejects.toBeInstanceOf(PayError);
    // The created order asking more than the check said is held to the plan too.
    await expect(quoteOrder(order(10), liveEnv, at("10", "10.5"))).rejects.toThrow(/2% above/);
    await expect(
      quoteOrder({ ...order(10), planUsdc: Number.NaN }, liveEnv, at("10")),
    ).rejects.toThrow(/Plan again/);
  });

  it("checks the wallet's USDC and SOL before creating the order", async () => {
    await expect(quoteOrder(order(5.1), liveEnv, upstream({ usdcRaw: "4999999" }))).rejects.toThrow(
      /holds 4\.99 USDC; the card needs 5\.00/,
    );
    await expect(quoteOrder(order(5.1), liveEnv, upstream({ lamports: 0 }))).rejects.toThrow(
      /pays the Solana network fee/,
    );
  });

  it("adds the gift fee as its own line and a receipt, leaving the payment untouched", async () => {
    const env = { ...liveEnv, FEE_WALLET: PAY_TO, APP_REFERENCE: REFERENCE };
    const q = await quoteOrder(order(5.1), env, upstream());
    expect(q.fee).toEqual({ bps: 500, usdc: 0.25, wallet: PAY_TO });
    expect(inspectPayment(q.tx.base64, OWNER).amount).toBe(5_000_000n);
    const receipt = VersionedTransaction.deserialize(
      Buffer.from(q.receipt?.base64 ?? "", "base64"),
    );
    expect(receipt.message.staticAccountKeys[0]?.toBase58()).toBe(OWNER);
    const memo = Buffer.from(receipt.message.compiledInstructions[1]?.data ?? []).toString("utf8");
    expect(memo).toMatch(/^spend-the-bag gift: 5\.00 [0-9a-f]{32}$/);
    await expect(quoteOrder(order(5.1), env, upstream({ usdcRaw: "5100000" }))).rejects.toThrow(
      /plus a 0.25 service fee/,
    );
    const plain = await quoteOrder(order(5.1), liveEnv, upstream());
    expect(plain.fee).toEqual({ bps: 0, usdc: 0, wallet: null });
    expect(plain.receipt).toBeNull();
  });

  it("seals the order into the receipt memo when GIFT_RECEIPT_KEY is set", async () => {
    const key = Buffer.alloc(32, 7);
    const env = { ...liveEnv, APP_REFERENCE: REFERENCE, GIFT_RECEIPT_KEY: key.toString("base64") };
    const q = await quoteOrder(order(5.1), env, upstream());
    const receipt = VersionedTransaction.deserialize(
      Buffer.from(q.receipt?.base64 ?? "", "base64"),
    );
    const memo = Buffer.from(receipt.message.compiledInstructions[1]?.data ?? []).toString("utf8");
    const parsed = parseMemo(memo);
    expect(parsed).toMatchObject({ kind: "gift2", orderId: ORDER_ID });
    if (parsed?.kind !== "gift2") throw new Error("memo");
    expect(memo.length).toBeLessThanOrEqual(MAX_GIFT_MEMO);
    const paymentHash = await messageHash(
      VersionedTransaction.deserialize(Buffer.from(q.tx.base64, "base64")).message.serialize(),
    );
    expect(parsed.paymentHash).toBe(paymentHash);
    expect(
      unsealOrderToken(key, parsed.sealed, { wallet: OWNER, orderId: ORDER_ID, paymentHash }),
    ).toBe(TOKEN);
    // The summary never shows the sealed token.
    expect(q.receipt?.summary).not.toContain(parsed.sealed);
    expect(q.receipt?.summary).toMatch(/DUST points/);
  });

  it("refuses to pay from the demo catalog", async () => {
    await expect(quoteOrder({ ...order(10, 10, "demo-amazon-usd") }, {})).rejects.toThrow(
      /live card catalog/,
    );
  });

  it("sends only a signed payment from the user's own wallet", async () => {
    const q = await quoteOrder(order(5.1), liveEnv, upstream());
    await expect(
      payOrder({ owner: OWNER, signedTx: q.tx.base64 }, liveEnv, upstream()),
    ).rejects.toThrow(/did not sign/);
    await expect(
      payOrder({ owner: PAY_TO, signedTx: q.tx.base64 }, liveEnv, upstream()),
    ).rejects.toThrow(/not from your wallet/);
    const tx = VersionedTransaction.deserialize(Buffer.from(q.tx.base64, "base64"));
    tx.signatures[0] = new Uint8Array(64).fill(7);
    const signedTx = Buffer.from(tx.serialize()).toString("base64");
    const { signature } = await payOrder({ owner: OWNER, signedTx }, liveEnv, upstream());
    expect(signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);
  });
});

describe("order status", () => {
  it("maps provider states and deliveries", () => {
    const done = normaliseStatus(
      {
        order_id: ORDER_ID,
        order_state: "Done",
        payment_state: "PaymentReceived",
        deliveries: [
          {
            delivery_state: "Delivered",
            deliverable: {
              brand_name: "Steam",
              denomination: "10 USD",
              pin_code: "ABCD-1234",
              security_code: "999",
            },
          },
          { deliverable: { brand_name: "Amazon.com", pin_code: "https://redeem.example/x" } },
        ],
      },
      ORDER_ID,
    );
    expect(done).toEqual({
      order_id: ORDER_ID,
      status: "completed",
      deliveries: [
        {
          delivery_state: "Delivered",
          brand_name: "Steam",
          product_name: "Steam 10 USD",
          voucher_code: "ABCD-1234",
          pin: "999",
        },
        { brand_name: "Amazon.com", url: "https://redeem.example/x" },
      ],
    });
    const state = (order_state: string, extra = {}) =>
      normaliseStatus({ order: { order_state, ...extra } }, ORDER_ID).status;
    expect(state("Expired")).toBe("expired");
    expect(state("Canceled")).toBe("failed");
    expect(state("WaitingForPayment")).toBe("processing");
    expect(state("WaitingForManualAction")).toBe("processing");
    expect(state("Unknown", { payment_state: "Expired" })).toBe("expired");
  });

  it("looks an order up with its token, never logging it", async () => {
    const seen: { tool: string; args: Record<string, unknown> }[] = [];
    const s = await orderStatus(
      ORDER_ID,
      TOKEN,
      upstream({ status: { order_id: ORDER_ID, order_state: "WaitingForPayment" } }, seen),
    );
    expect(s.status).toBe("processing");
    expect(seen[0]?.args).toEqual({ order_id: ORDER_ID, order_token: TOKEN });
    await expect(orderStatus(ORDER_ID, "", upstream())).rejects.toThrow(/Bad order token/);
    await expect(orderStatus("../x", TOKEN, upstream())).rejects.toThrow(/Bad order id/);
  });
});

describe("associated token address", () => {
  it("matches web3.js derivation", async () => {
    const [expected] = PublicKey.findProgramAddressSync(
      [
        new PublicKey(PAY_TO).toBuffer(),
        new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(),
        new PublicKey(USDC_MINT).toBuffer(),
      ],
      new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    );
    expect(await associatedTokenAddress(PAY_TO, USDC_MINT)).toBe(expected.toBase58());
  });
});
