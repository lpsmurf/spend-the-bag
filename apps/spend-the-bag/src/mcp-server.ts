// Spend the Bag MCP server. Every tool is a thin wrapper over the app's own lib: valuation,
// plans, fees, charities, catalog and the DUST ledger. Agents prepare, users sign: nothing here
// holds a key, signs or broadcasts. `prepare_*` returns a link to the app (or unsigned
// transactions) and the user signs in their own wallet.
import {
  CallLog,
  type CallRef,
  formatMoney,
  isFigure,
  type Maybe,
  rpc,
  USDC_MINT,
} from "@long-tail/core";
import {
  CoinGeckoClient,
  ConfigError,
  getWalletBalances,
  InvalidAddressError,
  jupiterOptionsFromEnv,
  jupiterQuote,
} from "@long-tail/core/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { demoCatalog } from "../lib/catalog";
import { CHARITIES, charityById, MAX_GIVE_USDC, MIN_GIVE_USDC } from "../lib/charities";
import { CURRENCIES } from "../lib/currency";
import { APP_URL, buildDeepLink } from "../lib/deeplink";
import { feeLine } from "../lib/fees";
import { catalogFromEnv, parseProductId } from "../lib/server/catalog-live";
import { GiveError, quoteGive } from "../lib/server/give";
import { buildHoldings, DEFAULT_RPC_URL } from "../lib/server/holdings";
import { buildSwaps, PayError } from "../lib/server/pay";
import {
  buildGivePlan,
  buildPlan,
  type CoverPlan,
  PlanError,
  SLIPPAGE_BPS,
} from "../lib/server/plan";
import { readPoints } from "../lib/server/points";
import type { HoldingRow } from "../lib/types";

type Env = Record<string, string | undefined>;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const MAX_ROWS = 40;
/** A quote this far from spot is refused rather than shown as a normal one. */
const MAX_QUOTE_IMPACT_PCT = 20;
const ATTRIBUTION = "Data by CoinGecko API (https://www.coingecko.com/en/api).";

const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });
const failure = (t: string): CallToolResult => ({
  content: [{ type: "text", text: t }],
  isError: true,
});

/** `[source endpoint @ time]` for every call behind a figure. */
function refs(sources: CallRef[]): string {
  const seen = new Set<string>();
  for (const r of sources) seen.add(`${r.source} ${r.endpoint} @ ${r.asOf}`);
  return seen.size > 0 ? ` [${[...seen].join("; ")}]` : "";
}

function why(m: Maybe<number>): string {
  return m.kind === "missing" ? `n/a (${m.reason}${m.detail ? `: ${m.detail}` : ""})` : "";
}

const local = (m: Maybe<number>, cur: string) =>
  isFigure(m) ? `${formatMoney(m.value, cur)}${refs(m.sources)}` : why(m);
const usdcText = (m: Maybe<number>) =>
  isFigure(m) ? `${m.value.toFixed(2)} USDC${refs(m.sources)}` : why(m);

const wallet = z.string().regex(BASE58).describe("Solana wallet address (public key)");
const currency = z
  .string()
  .optional()
  .describe(`Currency to show amounts in (default USD): ${CURRENCIES.join(", ")}`);

function currencyOf(c: string | undefined): string {
  const u = (c ?? "USD").toUpperCase();
  if (!(CURRENCIES as readonly string[]).includes(u))
    throw new PlanError(`Unsupported currency ${u}. Use one of: ${CURRENCIES.join(", ")}.`);
  return u;
}

function rowLine(r: HoldingRow, cur: string): string {
  const name = r.name ?? `${r.mint.slice(0, 4)}...${r.mint.slice(-4)}`;
  const amount =
    typeof r.amount === "number"
      ? r.amount.toLocaleString("en-US", { maximumFractionDigits: 6 })
      : "amount unavailable";
  return `- ${name}${r.symbol ? ` (${r.symbol})` : ""}: ${amount}, worth ${local(r.value, cur)}, ${r.class}: ${r.reason}`;
}

function planLines(plan: CoverPlan, cur: string): string[] {
  const lines: string[] = [];
  lines.push(`Needs: ${usdcText(plan.needUsdc)} (about ${local(plan.priceLocal, cur)})`);
  lines.push(
    `${feeLine(plan.fee)}${plan.fee.wallet ? ` Paid to ${plan.fee.wallet}, on top of the amount.` : ""}`,
  );
  if (isFigure(plan.needUsdc))
    lines.push(
      `Total that leaves the wallet: ${(plan.needUsdc.value + plan.fee.usdc).toFixed(2)} USDC (amount plus fee)`,
    );
  if (isFigure(plan.usdcHeld) && plan.usdcHeld.value > 0)
    lines.push(`Already held, used first: ${usdcText(plan.usdcHeld)}`);
  if (plan.legs.length === 0) lines.push("No tokens need to be sold.");
  for (const l of plan.legs) {
    const amt = l.amount.toLocaleString("en-US", { maximumFractionDigits: 6 });
    lines.push(
      l.outputMint && l.mode === "ExactOut"
        ? `- Swap ${amt} ${l.symbol ?? "USDC"} for exactly ${(Number(l.outAmount ?? 0) / 1e9).toFixed(4)} SOL (Jupiter, ${SLIPPAGE_BPS / 100}% slippage)`
        : l.outputMint
          ? `- Swap ${amt} ${l.symbol ?? l.name ?? l.mint} into SOL for at least ${usdcText(l.minUsdc)} in value (Jupiter, ${SLIPPAGE_BPS / 100}% slippage)`
          : `- Sell ${amt} ${l.symbol ?? l.name ?? l.mint} for at least ${usdcText(l.minUsdc)} (Jupiter, ${SLIPPAGE_BPS / 100}% slippage)`,
    );
  }
  if (plan.quotesUnavailable) lines.push("Quotes are unavailable right now: coverage is unknown.");
  else if (plan.balanceStale)
    lines.push("The wallet balance is out of date: coverage not confirmed.");
  else if (plan.covered)
    lines.push(`Covered, with ${usdcText(plan.coveredUsdc)} guaranteed after price movement.`);
  else lines.push(`Not covered: about ${local(plan.shortfallLocal, cur)} short.`);
  lines.push(`Quotes expire ${new Date(plan.expiresAt).toISOString()}.`);
  return lines;
}

/** Decimals from the SPL mint account on chain. Throws (no quote) if it cannot be read. */
async function mintDecimals(mint: string, opts: Parameters<typeof rpc>[2]): Promise<number> {
  let info: unknown;
  try {
    const { result } = await rpc<{
      value: { data?: { parsed?: { type?: string; info?: { decimals?: unknown } } } } | null;
    }>("getAccountInfo", [mint, { encoding: "jsonParsed" }], opts);
    info = result?.value?.data?.parsed;
  } catch {
    info = undefined;
  }
  const p = info as { type?: string; info?: { decimals?: unknown } } | undefined;
  const d = p?.type === "mint" ? p.info?.decimals : undefined;
  if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 18)
    throw new PlanError(
      "Could not read this token's decimals from its mint account on chain, so no quote is given.",
    );
  return d;
}

export interface McpDeps {
  env?: Env;
  fetch?: typeof fetch;
}

export function createSpendTheBagServer(deps: McpDeps = {}): McpServer {
  const env = deps.env ?? process.env;
  const f = deps.fetch;
  const fOpt = f ? { fetch: f } : {};
  const rpcOpts = { rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC_URL, ...fOpt };
  const appUrl = env.SPEND_THE_BAG_URL || APP_URL;
  const server = new McpServer({ name: "spend-the-bag", version: "0.1.0" });

  /** Registers a tool whose failures come back as a readable error, never a stack or a key. */
  const tool = <S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<string>,
  ) => {
    const handler = async (args: z.infer<z.ZodObject<S>>): Promise<CallToolResult> => {
      try {
        return text(await run(args));
      } catch (err) {
        if (err instanceof ConfigError) return failure(`Server is not configured: ${err.message}`);
        if (
          err instanceof PlanError ||
          err instanceof GiveError ||
          err instanceof PayError ||
          err instanceof InvalidAddressError
        )
          return failure(err.message);
        console.error(`${name} failed`, err instanceof Error ? err.message : err);
        return failure("Something went wrong upstream. Try again in a minute.");
      }
    };
    // The SDK's callback type is too deep to infer from a generic shape: the schema validates args.
    server.registerTool(name, { title, description, inputSchema }, handler as never);
  };

  const holdings = (owner: string, cur: string) => buildHoldings(owner, cur, env, f);

  tool(
    "get_balance",
    "Wallet balance in local money",
    "Every token in a Solana wallet valued in local money, each classed as spendable, thin (hard to sell), dust (too small) or no market, with totals. Every figure carries the CoinGecko call behind it. Read-only.",
    { wallet, currency },
    async ({ wallet: w, currency: c }) => {
      const cur = currencyOf(c);
      const h = await holdings(w, cur);
      const lines = [
        `Wallet ${w} in ${h.currency}, read ${h.asOf}`,
        `Total: ${local(h.totals.all, h.currency)}`,
        `Spendable after slippage: ${local(h.totals.spendable, h.currency)}`,
      ];
      if (h.truncated)
        lines.push(`Incomplete: only the first ${h.truncated.shown} tokens were read.`);
      if (h.rows.length === 0) lines.push("This wallet has no tokens.");
      for (const r of h.rows.slice(0, MAX_ROWS)) lines.push(rowLine(r, h.currency));
      if (h.rows.length > MAX_ROWS) lines.push(`...and ${h.rows.length - MAX_ROWS} more tokens.`);
      lines.push("", ATTRIBUTION);
      return lines.join("\n");
    },
  );

  tool(
    "find_dust",
    "Find dust and thin tokens",
    "The wallet's dust (too small to spend) and thin (hard to sell) tokens, with spot value and what selling all of it would return after pool depth and slippage. Read-only.",
    { wallet, currency },
    async ({ wallet: w, currency: c }) => {
      const h = await holdings(w, currencyOf(c));
      const small = h.rows.filter((r) => r.class === "dust" || r.class === "thin");
      if (small.length === 0) return `No dust or thin tokens in ${w}.\n\n${ATTRIBUTION}`;
      const lines = [`${small.length} dust or thin tokens in ${w} (${h.currency}):`];
      for (const r of small.slice(0, MAX_ROWS)) {
        lines.push(rowLine(r, h.currency));
        lines.push(`  Worth after slippage: ${r.exit ? local(r.exit, h.currency) : "n/a"}`);
      }
      lines.push("", ATTRIBUTION);
      return lines.join("\n");
    },
  );

  tool(
    "get_swap_quote",
    "Jupiter swap quote",
    'Live Jupiter quote for selling a token (default into USDC): amount out, minimum out after 1% slippage and price impact. `amount` is WHOLE TOKENS as a decimal string ("1" is one SOL, "0.5" is half), never lamports or other base units. Decimals are always read from the mint account on chain; there is no decimals input, and if they cannot be read no quote is given. A quote with price impact above 20% is refused as unsafe. Read-only; nothing is built or signed.',
    {
      wallet: wallet.optional(),
      inputMint: z.string().regex(BASE58).describe("Mint of the token to sell"),
      amount: z
        .string()
        .max(40)
        .regex(/^\d+(\.\d+)?$/)
        .describe(
          'Whole tokens to sell, as a decimal string like "1" or "0.5". NOT base units: "1000000000" means one billion tokens.',
        ),
      outputMint: z.string().regex(BASE58).optional().describe("Mint to receive (default USDC)"),
    },
    async ({ wallet: w, inputMint, amount, outputMint }) => {
      const out = outputMint ?? USDC_MINT;
      // Authoritative decimals come from the mint account itself; fail closed if unreadable.
      let dec: number | undefined;
      let symbol: string | undefined;
      let held: string | undefined;
      let heldRaw = 0n;
      if (inputMint === USDC_MINT) [dec, symbol] = [6, "USDC"];
      else if (inputMint === WSOL_MINT) [dec, symbol] = [9, "SOL"];
      if (w) {
        const client = CoinGeckoClient.fromEnv(env, fOpt);
        const { holdings: hs } = await getWalletBalances(client, w);
        const row = hs.find((x) => x.mint === inputMint);
        if (row && !row.amountUnavailable) {
          if (dec === undefined) dec = await mintDecimals(inputMint, rpcOpts);
          if (dec !== row.decimals)
            throw new PlanError("The wallet's decimals for this token disagree with the mint's.");
          symbol ??= row.symbol;
          heldRaw = BigInt(row.rawAmount);
          held = `${(Number(row.rawAmount) / 10 ** row.decimals).toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
        } else held = "0";
      }
      if (dec === undefined) dec = await mintDecimals(inputMint, rpcOpts);
      const [whole = "0", frac = ""] = amount.split(".");
      if (frac.length > dec) throw new PlanError(`This token has only ${dec} decimals.`);
      const rawAmount = BigInt(whole) * 10n ** BigInt(dec) + BigInt(frac.padEnd(dec, "0") || "0");
      if (rawAmount === 0n) throw new PlanError("Amount must be above zero.");
      if (w && heldRaw > 0n && rawAmount > heldRaw)
        throw new PlanError(
          `You asked to sell ${amount}, but the wallet holds ${held}. \`amount\` is in whole tokens, not base units.`,
        );
      const raw = rawAmount.toString();
      const label = symbol ?? `${inputMint.slice(0, 4)}...${inputMint.slice(-4)}`;
      const log = new CallLog();
      const q = await jupiterQuote(
        { inputMint, outputMint: out, amount: raw, mode: "ExactIn", slippageBps: SLIPPAGE_BPS },
        jupiterOptionsFromEnv(env, { log, ...fOpt }),
      );
      const impact = q.priceImpactPct * 100;
      if (impact > MAX_QUOTE_IMPACT_PCT)
        throw new PlanError(
          `Refusing to present this quote: selling ${amount} ${label} (whole tokens) has a price impact of ${impact.toFixed(2)}%, far above the ${MAX_QUOTE_IMPACT_PCT}% limit. The amount is probably too large, or entered in base units instead of whole tokens. Try a smaller amount.`,
        );
      const usdc = out === USDC_MINT;
      const show = (base: string) =>
        usdc ? `${(Number(base) / 1e6).toFixed(6)} USDC` : `${base} base units`;
      return [
        `Sell ${amount} ${label} (whole tokens${symbol ? "" : `, mint ${inputMint}`})${held !== undefined ? `, wallet holds ${held}` : ""}`,
        `You get about ${show(q.outAmount.value)}${refs(q.outAmount.sources)}`,
        `At least ${show(q.otherAmountThreshold)} after ${SLIPPAGE_BPS / 100}% slippage${refs(q.outAmount.sources)}`,
        `Price impact: ${impact.toFixed(2)}%${refs(q.outAmount.sources)}`,
        `Quote expires ${q.expiresAt}.`,
      ].join("\n");
    },
  );

  tool(
    "list_services",
    "List gift cards, top-ups and eSIMs",
    "What can be bought for a country: gift cards, phone top-ups and eSIMs. Says plainly when it is the demo catalog (face values only, estimated prices, not payable). Read-only.",
    {
      country: z.string().length(2).optional().describe("2-letter country code (default US)"),
      kind: z.enum(["giftcard", "topup", "esim"]).optional(),
    },
    async ({ country, kind }) => {
      const cc = (country ?? "US").toUpperCase();
      let catalog = catalogFromEnv(env, fOpt);
      const want = kind && { giftcard: "gift_card", topup: "top_up", esim: "esim" }[kind];
      let all: Awaited<ReturnType<typeof catalog.list>>;
      let unreachable = false;
      try {
        all = await catalog.list(cc);
      } catch {
        // Cryptorefills not answering: say so and show the demo, which can't be bought.
        unreachable = catalog.live;
        catalog = demoCatalog;
        all = await catalog.list(cc);
      }
      const products = all.filter((p) => !want || p.kind === want);
      const lines = [
        ...(unreachable ? ["The card provider (Cryptorefills) is not answering right now."] : []),
        catalog.live
          ? `Live catalog (Cryptorefills MCP) for ${cc}: prices come from the merchant; range cards are priced when planned.`
          : `DEMO catalog for ${cc}: illustrative products with face values only. USDC costs are estimates from CoinGecko exchange rates and these cannot be bought until the live catalog is on.`,
      ];
      if (products.length === 0) lines.push("No matching products.");
      for (const p of products) {
        const opts = p.options
          .map((o) => {
            const price =
              o.priceUsdc !== undefined
                ? ` for ${o.priceUsdc.toFixed(2)} USDC${o.priceRef ? refs([o.priceRef]) : ""}`
                : "";
            return `${formatMoney(o.value, p.currency)}${price}`;
          })
          .join(", ");
        lines.push(`- ${p.brand} (${p.kind}) id=${p.id}: ${opts}`);
      }
      return lines.join("\n");
    },
  );

  tool(
    "list_charities",
    "List official charities",
    "The fixed list of charities Spend the Bag can send to, with their wallet addresses and the public sources that publish them. Nothing else can receive a donation. Read-only.",
    {},
    async () => {
      const rows = CHARITIES.map(
        (c) =>
          `- ${c.name}, campaign "${c.campaign}" id=${c.id}\n  wallet ${c.wallet} accepts ${c.accepts.join("/")}\n  ${c.url}\n  verified: ${c.verifiedBy}`,
      );
      return [...rows, `Donations are ${MIN_GIVE_USDC} to ${MAX_GIVE_USDC} USDC.`].join("\n");
    },
  );

  const purchaseArgs = {
    wallet,
    productId: z.string().min(1).max(120).describe("Product id from list_services"),
    amount: z.number().positive().describe("Face value to buy, one of the product's amounts"),
    currency,
    country: z
      .string()
      .length(2)
      .optional()
      .describe("2-letter country the product is sold in (read from the id when it has one)"),
  };
  const countryOf = (productId: string, country?: string) => {
    const cc = country?.toUpperCase() ?? parseProductId(productId)?.country;
    if (!cc) throw new PlanError("Pass `country` for this product.");
    return cc;
  };
  const donationArgs = {
    wallet,
    charityId: z.string().min(1).max(64).describe("Charity id from list_charities"),
    amount: z
      .number()
      .min(MIN_GIVE_USDC)
      .max(MAX_GIVE_USDC)
      .describe("USDC the charity receives (1 to 50, whole cents); the fee is added on top"),
    currency,
  };

  tool(
    "plan_purchase",
    "Plan a purchase",
    "Which tokens to sell, with Jupiter quotes, the card price, the 5% service fee and the total, to buy a gift card, top-up or eSIM. Read-only: nothing is built or signed.",
    purchaseArgs,
    async ({ wallet: w, productId, amount, currency: c, country }) => {
      const cur = currencyOf(c);
      const plan = await buildPlan(
        {
          owner: w,
          productId,
          denomination: amount,
          currency: cur,
          country: countryOf(productId, country),
        },
        env,
        f,
      );
      return [
        `${plan.product.brand} ${formatMoney(plan.denomination, plan.product.currency)}${plan.livePrice ? "" : " (price estimated from exchange rates; the merchant quote comes with payment)"}`,
        ...planLines(plan, cur),
        plan.payable ? "" : "This is from the demo catalog: it cannot be paid for yet.",
        "",
        ATTRIBUTION,
      ]
        .filter((l, i, a) => l !== "" || a[i - 1] !== "")
        .join("\n");
    },
  );

  tool(
    "plan_donation",
    "Plan a donation",
    "Which tokens to sell, with Jupiter quotes and the fee breakdown, to give to a listed charity. `amount` is the USDC value the user chooses; the charity receives USDC, or SOL for charities that only take SOL. The service fee (1.5%) is added on top. Read-only.",
    donationArgs,
    async ({ wallet: w, charityId, amount, currency: c }) => {
      const cur = currencyOf(c);
      const plan = await buildGivePlan(
        { owner: w, charityId, amountUsdc: amount, currency: cur },
        env,
        f,
      );
      const head =
        plan.asset === "SOL"
          ? `Give ≈${(Number(plan.solLamports ?? 0) / 1e9).toFixed(4)} SOL (${plan.amountUsdc.toFixed(2)} USDC) to ${plan.charity.name} (${plan.charity.campaign}), wallet ${plan.charity.wallet}`
          : `Give ${plan.amountUsdc.toFixed(2)} USDC to ${plan.charity.name} (${plan.charity.campaign}), wallet ${plan.charity.wallet}`;
      return [head, ...planLines(plan, cur), "", ATTRIBUTION].join("\n");
    },
  );

  const unsignedNote =
    "Nothing has been signed or sent. The server holds no key: open the link, connect your own wallet and approve there.";

  const swapTxs = async (w: string, plan: CoverPlan): Promise<string[]> => {
    if (plan.legs.length === 0) return [];
    const { txs } = await buildSwaps(
      w,
      plan.legs.map((l) => ({
        mint: l.mint,
        rawAmount: l.rawAmount,
        ...(l.outputMint ? { outputMint: l.outputMint } : {}),
        ...(l.mode ? { mode: l.mode } : {}),
        ...(l.outAmount ? { outAmount: l.outAmount } : {}),
      })),
      env,
      f,
    );
    return [
      "",
      `Unsigned swap transactions (${txs.length}), base64, for your wallet to sign. Quotes go stale fast: the link is safer.`,
      ...txs.map((t, i) => `${i + 1}. ${t.summary} (expires ${t.expiresAt})\n${t.base64}`),
    ];
  };

  tool(
    "prepare_purchase",
    "Prepare a purchase (link only)",
    "PREPARE ONLY. Re-plans the purchase and returns a link to the Spend the Bag app with it prefilled, so the user signs in their own wallet. Never signs or broadcasts. Set includeUnsigned for the unsigned swap transactions as well.",
    {
      ...purchaseArgs,
      includeUnsigned: z.boolean().optional().describe("Also return unsigned swap transactions"),
    },
    async ({ wallet: w, productId, amount, currency: c, country, includeUnsigned }) => {
      const cur = currencyOf(c);
      const cc = countryOf(productId, country);
      const plan = await buildPlan(
        { owner: w, productId, denomination: amount, currency: cur, country: cc },
        env,
        f,
      );
      const head = `Prepare ${plan.product.brand} ${formatMoney(plan.denomination, plan.product.currency)}`;
      if (!plan.payable)
        return [
          head,
          ...planLines(plan, cur),
          "",
          "Demo catalog item: it cannot be bought yet.",
        ].join("\n");
      if (!plan.covered)
        return [head, ...planLines(plan, cur), "", "Not covered, so nothing was prepared."].join(
          "\n",
        );
      const link = buildDeepLink(
        { intent: "buy", currency: cur, country: cc, productId, denomination: amount },
        appUrl,
      );
      return [
        head,
        ...planLines(plan, cur),
        "",
        `Sign in your wallet: open ${link}`,
        "The app asks for the email the card goes to, asks your wallet to approve the swaps (only if USDC is needed), then checks and creates the Cryptorefills order and asks your wallet to approve the exact USDC payment to it (your wallet pays a small SOL network fee).",
        unsignedNote,
        ...(includeUnsigned ? await swapTxs(w, plan) : []),
        "",
        ATTRIBUTION,
      ].join("\n");
    },
  );

  tool(
    "prepare_donation",
    "Prepare a donation (link only)",
    "PREPARE ONLY. Re-plans the donation and returns a link to the Spend the Bag app with it prefilled, so the user signs in their own wallet. Never signs or broadcasts. Set includeUnsigned for the unsigned transaction(s): the swaps into the charity's asset, or the donation itself when the wallet already holds enough of it.",
    { ...donationArgs, includeUnsigned: z.boolean().optional() },
    async ({ wallet: w, charityId, amount, currency: c, includeUnsigned }) => {
      const cur = currencyOf(c);
      const plan = await buildGivePlan(
        { owner: w, charityId, amountUsdc: amount, currency: cur },
        env,
        f,
      );
      const head =
        plan.asset === "SOL"
          ? `Prepare ≈${(Number(plan.solLamports ?? 0) / 1e9).toFixed(4)} SOL (${plan.amountUsdc.toFixed(2)} USDC) for ${plan.charity.name}`
          : `Prepare ${plan.amountUsdc.toFixed(2)} USDC for ${plan.charity.name}`;
      if (!plan.covered)
        return [head, ...planLines(plan, cur), "", "Not covered, so nothing was prepared."].join(
          "\n",
        );
      const link = buildDeepLink(
        { intent: "give", currency: cur, charityId, amountUsdc: plan.amountUsdc },
        appUrl,
      );
      const out = [
        head,
        ...planLines(plan, cur),
        "",
        `Sign in your wallet: open ${link}`,
        unsignedNote,
      ];
      if (includeUnsigned) {
        if (plan.legs.length > 0) out.push(...(await swapTxs(w, plan)));
        else {
          const q = await quoteGive(
            {
              owner: w,
              charityId,
              amountUsdc: amount,
            },
            env,
            f,
          );
          out.push(
            "",
            "Unsigned donation transaction, base64, for your wallet to sign:",
            `${q.tx.summary} (expires ${q.tx.expiresAt}; total ${q.totalUsdc.toFixed(2)} USDC)`,
            q.tx.base64,
          );
        }
      }
      out.push("", ATTRIBUTION);
      return out.join("\n");
    },
  );

  tool(
    "get_receipt",
    "Verify a payment or donation",
    "Checks a Solana transaction signature on chain: confirmed or failed, and whether it is a Spend the Bag donation or gift card receipt that earned DUST points. Read-only.",
    { signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/) },
    async ({ signature }) => {
      const { result: status } = await rpc<{
        value: ({ err: unknown; confirmationStatus?: string } | null)[];
      }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }], rpcOpts);
      const st = status.value[0];
      const state = !st
        ? "pending"
        : st.err
          ? "failed"
          : st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized"
            ? "confirmed"
            : "pending";
      if (state !== "confirmed")
        return `Transaction ${signature} is ${state}. Nothing to verify yet.`;
      const { result: tx } = await rpc<{
        transaction: { message: { accountKeys: { pubkey: string }[] } };
      } | null>(
        "getTransaction",
        [
          signature,
          { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
        ],
        rpcOpts,
      );
      const signer = tx?.transaction.message.accountKeys[0]?.pubkey;
      const lines = [
        `Transaction ${signature} is confirmed on chain${signer ? `, signed by ${signer}` : ""}.`,
      ];
      if (!signer) return lines.join("\n");
      const pts = await readPoints(signer, env, f);
      if (!pts.enabled) {
        lines.push(
          "DUST points are not enabled on this server, so it cannot say if this earned any.",
        );
        return lines.join("\n");
      }
      const e = pts.entries.find(
        (x) => x.signature === signature || x.paymentSignature === signature,
      );
      if (!e) {
        lines.push(
          "It is not a scored Spend the Bag donation or gift card receipt (no DUST points).",
        );
        return lines.join("\n");
      }
      const charity = e.charityId ? charityById(e.charityId)?.name : undefined;
      lines.push(
        e.kind === "give"
          ? `Donation of ${(Number(e.usdcBase) / 1e6).toFixed(2)} USDC to ${charity ?? e.charityId}.`
          : `Gift card payment of ${(Number(e.usdcBase) / 1e6).toFixed(2)} USDC.`,
        `Points earned: ${e.points}${e.blockTime ? ` (block time ${new Date(e.blockTime * 1000).toISOString()})` : ""}.`,
      );
      return lines.join("\n");
    },
  );

  tool(
    "get_dust_points",
    "DUST points",
    "A wallet's DUST points, rebuilt from on-chain donations and gift card receipts: one point per US cent. Points carry no promise of value. Read-only.",
    { wallet },
    async ({ wallet: w }) => {
      const pts = await readPoints(w, env, f);
      if (!pts.enabled)
        return "DUST points are not enabled on this server (no APP_REFERENCE configured).";
      const total = pts.points ? `${pts.points.value}${refs(pts.points.sources)}` : "0";
      const lines = [`DUST points for ${w}: ${total}`];
      if (!pts.complete) lines.push("The scan stopped early: older activity may be missing.");
      for (const e of pts.entries.slice(0, 20))
        lines.push(
          `- ${e.kind === "give" ? "donation" : "gift card"} ${(Number(e.usdcBase) / 1e6).toFixed(2)} USDC, ${e.points} points, ${e.signature}`,
        );
      if (pts.entries.length === 0) lines.push("No donations or gift cards yet.");
      return lines.join("\n");
    },
  );

  return server;
}
