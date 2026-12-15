/**
 * Recorded-shape mock upstreams for the Spend the Bag end-to-end tests (loaded by
 * e2e/intercept.mjs). Synthetic values, shaped like the real CoinGecko (wallet balances, prices, pools), Jupiter,
 * Solana RPC and Cryptorefills MCP responses used in the unit tests. A wallet with one liquid token,
 * one thin token and some dust.
 */

export const SAMPLE_WALLET = "AzobjEFXRyaE4BkSyiFwsq3BCU2mRqp4HNTS98aE9M1S";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const SOL_USD = "150";
const TOKENS = {
  // mint: [symbol, name, raw amount, decimals, usd price, top pool reserve usd]
  ABytMySviqganXkCUAqNNmHXA483JGvdhzTBqWHwScQ1: [
    "ALPHA",
    "Alpha",
    "250000000",
    6,
    "0.5",
    "8000000",
  ],
  "71sq1KWDikCRndryWDz2vGsBLJwxhskHXK5rAqeCkZCM": [
    "THIN",
    "Thin Coin",
    "900000000",
    6,
    "0.2",
    "900",
  ],
  F2DUqegmooU4hwfiAxVUKJTkeoJFcyS84pzwRxnj9cmW: ["DUST", "Dusty", "1000", 6, "0.3", "50000"],
  // A small, liquid leftover (about $8): what the dust sweep sells.
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: [
    "PEBBLE",
    "Pebble",
    "40000000000",
    5,
    "0.00002",
    "5000000",
  ],
};
const PRICES = Object.fromEntries([
  ...Object.entries(TOKENS).map(([m, t]) => [m, t[4]]),
  [USDC, "1"],
  [WSOL, SOL_USD],
]);

const json = (v, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

function rpc(body) {
  const req = JSON.parse(body);
  if (req.method === "getTokenAccountsByOwner") {
    const token2022 = JSON.stringify(req.params).includes("TokenzQd");
    const accounts = token2022
      ? []
      : [
          ...Object.entries(TOKENS).map(([mint, t]) => [mint, t[2], t[3]]),
          [USDC, "3000000", 6],
        ].map(([mint, amount, decimals]) => ({
          pubkey: `${mint.slice(0, 40)}Acct`,
          account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals } } } } },
        }));
    return json({ jsonrpc: "2.0", id: req.id, result: { value: accounts } });
  }
  if (req.method === "getTokenAccountBalance")
    return json({
      jsonrpc: "2.0",
      id: req.id,
      result: { value: { amount: "3000000", decimals: 6 } },
    });
  if (req.method === "getBalance")
    return json({ jsonrpc: "2.0", id: req.id, result: { value: 50_000_000 } });
  // Every account exists (the fee wallet's and the charity's USDC accounts).
  if (req.method === "getAccountInfo")
    return json({ jsonrpc: "2.0", id: req.id, result: { value: { lamports: 1 } } });
  if (req.method === "getLatestBlockhash")
    return json({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        value: {
          blockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N",
          lastValidBlockHeight: 1,
        },
      },
    });
  return json({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "e2e: no mock" } });
}

function coingecko(url) {
  const p = url.pathname;
  if (/\/onchain\/wallets\/[^/]+\/balances$/.test(p)) {
    const page = Number(url.searchParams.get("page") ?? "1");
    const rows = [
      ...Object.entries(TOKENS).map(([mint, t]) => [mint, ...t]),
      [USDC, "USDC", "USD Coin", "3000000", 6, "1", "50000000"],
    ];
    return json({
      data: {
        attributes: {
          balances:
            page === 1
              ? rows.map(([address, symbol, name, raw, decimals, price, reserve]) => ({
                  network: "solana",
                  address,
                  token_type: "token",
                  name,
                  symbol,
                  decimals,
                  balance_raw: raw,
                  price_usd: price,
                  total_reserve_in_usd: reserve,
                }))
              : [],
        },
      },
    });
  }
  if (p.includes("/onchain/simple/networks/solana/token_price/")) {
    const addrs = decodeURIComponent(p.split("/").at(-1)).split(",");
    return json({
      data: {
        attributes: { token_prices: Object.fromEntries(addrs.map((a) => [a, PRICES[a] ?? null])) },
      },
    });
  }
  if (p.includes("/onchain/networks/solana/tokens/multi/")) {
    const addrs = decodeURIComponent(p.split("/").at(-1)).split(",");
    const meta = { ...TOKENS, [USDC]: ["USDC", "USD Coin", "", 6, "1", "50000000"] };
    const known = addrs.filter((a) => meta[a]);
    return json({
      data: known.map((a) => ({
        id: `solana_${a}`,
        type: "token",
        attributes: { address: a, symbol: meta[a][0], name: meta[a][1] },
        relationships: { top_pools: { data: [{ id: `solana_pool_${a}` }] } },
      })),
      included: known.map((a) => ({
        id: `solana_pool_${a}`,
        type: "pool",
        attributes: { address: `pool_${a}`, reserve_in_usd: meta[a][5] },
      })),
    });
  }
  if (p.endsWith("/exchange_rates"))
    return json({
      rates: {
        btc: { name: "Bitcoin", unit: "BTC", value: 1, type: "crypto" },
        usd: { name: "US Dollar", unit: "$", value: 100000, type: "fiat" },
        eur: { name: "Euro", unit: "€", value: 92000, type: "fiat" },
        gbp: { name: "British Pound", unit: "£", value: 79000, type: "fiat" },
      },
    });
  if (p.endsWith("/simple/supported_vs_currencies")) return json(["usd", "eur", "gbp"]);
  return undefined;
}

function jupiter(url) {
  if (url.pathname.endsWith("/quote")) {
    const input = url.searchParams.get("inputMint");
    const output = url.searchParams.get("outputMint");
    const amount = Number(url.searchParams.get("amount"));
    const toWsol = (usd) => Math.floor((usd / Number(SOL_USD)) * 1e9);
    // Held USDC counts toward a SOL donation: quote it straight into WSOL.
    if (input === USDC && output === WSOL) {
      const out = toWsol(amount / 1e6);
      return json({
        inputMint: input,
        outputMint: output,
        inAmount: String(amount),
        outAmount: String(out),
        otherAmountThreshold: String(Math.floor(out * 0.99)),
        priceImpactPct: "0.001",
        routePlan: [],
      });
    }
    const t = TOKENS[input];
    if (!t) return json({ error: "No route" }, 400);
    // Thin pools lose a lot to price impact; the liquid one about 1%.
    const impact = Number(t[5]) < 10000 ? 0.4 : 0.01;
    const usd = (amount / 10 ** t[3]) * Number(t[4]) * (1 - impact);
    const out = output === WSOL ? toWsol(usd) : Math.floor(usd * 1e6);
    return json({
      inputMint: input,
      outputMint: url.searchParams.get("outputMint"),
      inAmount: String(amount),
      outAmount: String(out),
      otherAmountThreshold: String(Math.floor(out * 0.99)),
      priceImpactPct: String(impact),
      routePlan: [],
    });
  }
  return undefined;
}

/** Cryptorefills public MCP server: one brand with fixed values, one with a range. */
const ORDER_ID = "3f0e4c1a-2b5d-4e6f-8a9b-0c1d2e3f4a5b";
const ORDER_TOKEN = "e2e-order-token";
const ORDER_WALLET = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const fixed = (id, value, coin) => ({
  product_id: id,
  is_dynamic: false,
  denomination: `${value} USD`,
  coin: "USDC",
  coin_amount: coin,
  face_value: { currency_code: "USD", amount: { type: "fixed", price: String(value) } },
});
const BRANDS = {
  Steam: {
    brand: "Steam",
    family: "Steam",
    kind: "giftcard",
    category: "games",
    is_out_of_stock: false,
    products: [fixed("e2e-steam-2", 2, "2.04"), fixed("e2e-steam-10", 10, "10.20")],
  },
  "Amazon.com": {
    brand: "Amazon.com",
    family: "Amazon.com",
    kind: "giftcard",
    category: "e-commerce",
    is_out_of_stock: false,
    products: [
      {
        product_id: "e2e-amazon-range",
        is_dynamic: true,
        range: { min: 5, max: 500, currency: "USD", step_size: 1 },
        face_value: { currency_code: "USD", amount: { type: "range", min: "5.00", max: "500.00" } },
      },
    ],
  },
};

function cryptorefills(body, headers) {
  if (headers.get("user-agent") !== "Cryptorefills-MCP/1.0") return json({ error: "agent" }, 403);
  const req = JSON.parse(body);
  const { name, arguments: args } = req.params ?? {};
  const price = (b) => {
    const d = b.deliveries?.[0];
    if (!d) return "0";
    if (d.denomination === "range") return (Number(d.product_value) * 1.0372).toFixed(2);
    const p = Object.values(BRANDS)
      .flatMap((x) => x.products)
      .find((x) => x.denomination === d.denomination);
    return p?.coin_amount ?? "0";
  };
  const payload =
    name === "listBrands"
      ? {
          country_code: args.country_code,
          categories: Object.values(BRANDS).map(({ products, ...b }) => ({
            kind: b.kind,
            category: b.category,
            brands: [b],
          })),
        }
      : name === "listProductsForCountry"
        ? BRANDS[args.brand_name]
          ? [BRANDS[args.brand_name]]
          : []
        : name === "getProductPrice"
          ? {
              product_id: "e2e-amazon-range",
              is_dynamic: true,
              coin: "USDC",
              coin_amount: (Number(args.face_value) * 1.0372).toFixed(2),
            }
          : name === "validateOrder"
            ? { coin: "USDC", coin_amount: price(args.body), problems: [] }
            : name === "createOrder"
              ? {
                  order_id: ORDER_ID,
                  order_token: ORDER_TOKEN,
                  wallet_address: ORDER_WALLET,
                  coin_amount: price(args.body),
                  coin: "USDC",
                  payment_state: "WalletCreated",
                  order_state: "WaitingForPayment",
                }
              : name === "getOrderStatus"
                ? args.order_id === ORDER_ID && args.order_token === ORDER_TOKEN
                  ? {
                      order_id: ORDER_ID,
                      order_state: "Done",
                      payment_state: "PaymentReceived",
                      deliveries: [
                        {
                          delivery_state: "Delivered",
                          deliverable: {
                            brand_name: "Steam",
                            denomination: "2 USD",
                            pin_code: "E2E-CODE-1234",
                          },
                        },
                      ],
                    }
                  : { status: "error", error: "order not found" }
                : { status: "error", error: `Unknown tool: ${name}` };
  return json({
    jsonrpc: "2.0",
    id: req.id,
    result: {
      structuredContent: { result: payload },
      content: [{ type: "text", text: `OK: ${name}` }],
    },
  });
}

export async function handle({ url, body, headers }) {
  if (url.hostname === "rpc.e2e.test") return rpc(body);
  if (url.hostname === "pro-api.coingecko.com") return coingecko(url);
  if (url.hostname === "api.jup.ag") return jupiter(url);
  if (url.hostname === "api.cryptorefills.com" && url.pathname === "/mcp/http")
    return cryptorefills(body, headers);
  return undefined;
}
