import "server-only";
import {
  CallLog,
  derive,
  type Figure,
  figure,
  getHoldings,
  isFigure,
  type Maybe,
  missing,
  rpc,
  USDC_MINT,
  uiAmount,
  WRAPPED_SOL_MINT,
  withFreshness,
} from "@long-tail/core";
import {
  BALANCE_MAX_AGE_MS,
  CoinGeckoClient,
  getExchangeRates,
  getTokenPrices,
  JupiterHttpError,
  jupiterOptionsFromEnv,
  jupiterQuote,
  toFiat,
  valueHoldings,
} from "@long-tail/core/server";
import type { Product, ProductOption } from "../catalog";
import { type Charity, charityById, MAX_GIVE_USDC, MIN_GIVE_USDC } from "../charities";
import { type FeeView, feeConfigFromEnv, feeView, quoteFee, toBaseUnits } from "../fees";
import { MAX_LEGS } from "../limits";
import { BUFFER_PCT, isExpired, planSale, QUOTE_TTL_MS, quotesExpireAt } from "../plan";
import { pickSweep, sweepAmountUsdc } from "../sweep";
import { catalogFromEnv } from "./catalog-live";
import { GiveError, giveAmount, liveFeeConfig } from "./give";
import { DEFAULT_RPC_URL } from "./holdings";

export const SLIPPAGE_BPS = 100;
/**
 * SOL kept back when the plan sells the wallet's own SOL: network fees for the swaps and the
 * payment, plus rent for a USDC account the wallet may not have yet.
 */
export const SOL_RESERVE_LAMPORTS = 10_000_000n;

export interface PlanLegView {
  mint: string;
  name?: string;
  symbol?: string;
  amount: number;
  rawAmount: string;
  /** Minimum USDC out after slippage, from the Jupiter quote. */
  minUsdc: Maybe<number>;
  /**
   * Output mint when it is not USDC (wrapped SOL for SOL-only charities; Jupiter unwraps it to
   * native SOL). `rawAmount` base units of `mint` go in; ExactOut also fixes `outAmount` out.
   */
  outputMint?: string;
  mode?: "ExactIn" | "ExactOut";
  outAmount?: string;
}

/** What the plan must cover and how: shared by gift cards and Give. */
export interface CoverPlan {
  /** USDC already in the wallet, used before selling anything. */
  usdcHeld: Maybe<number>;
  needUsdc: Maybe<number>;
  /**
   * Service fee on top of `needUsdc` (lib/fees.ts), counted in what the plan covers. For a gift
   * card it is an estimate on the plan's price; the payment quote fixes it before signing.
   */
  fee: FeeView;
  priceLocal: Maybe<number>;
  legs: PlanLegView[];
  coveredUsdc: Maybe<number>;
  covered: boolean;
  /** True when Jupiter or a price source failed (not "no route"): coverage is unknown, not short. */
  quotesUnavailable: boolean;
  /**
   * True when any wallet balance the plan relies on (held USDC or a token it sells) was older than
   * `BALANCE_MAX_AGE_MS` by the time the plan was ready: coverage is not confirmed (not short
   * either) until the balances are fetched again.
   */
  balanceStale: boolean;
  shortfallLocal: Maybe<number>;
  /** Epoch ms when the quotes stop being safe to rely on. */
  expiresAt: number;
  callLog: ReturnType<CoinGeckoClient["log"]["toJSON"]>;
}

export interface PlanResponse extends CoverPlan {
  kind: "gift";
  product: Product;
  denomination: number;
  option: ProductOption;
  /** True when the USDC cost is the merchant's own price; false means an exchange-rate estimate. */
  livePrice: boolean;
  /** The product can be ordered: live catalog and a provider product id. */
  payable: boolean;
}

export interface GivePlanResponse extends CoverPlan {
  kind: "give";
  charity: Charity;
  /** USDC the charity receives: exactly what the user chose. */
  amountUsdc: number;
  /** What the charity receives: USDC, or SOL for charities that only publish a Solana address. */
  asset: "USDC" | "SOL";
  /** Lamports the charity receives, for SOL charities (the ExactOut target of the last leg). */
  solLamports?: string;
  /** Donations need no merchant: payable whenever covered. */
  payable: true;
}

export class PlanError extends Error {}

type Env = Record<string, string | undefined>;

/** A plan to give `amountUsdc` USDC to a charity from the registry, plus any fee on top. */
export async function buildGivePlan(
  args: {
    owner: string;
    charityId: string;
    amountUsdc: number;
    currency: string;
    /** Dust sweep: sell only these tokens, and do not count USDC already in the wallet. */
    onlyMints?: string[];
  },
  env: Env = process.env,
  fetchImpl?: typeof fetch,
): Promise<GivePlanResponse> {
  const charity = charityById(args.charityId);
  if (!charity) throw new PlanError("Pick a charity from the list.");
  let base: bigint;
  try {
    base = giveAmount(args.amountUsdc);
  } catch (err) {
    throw new PlanError(err instanceof GiveError ? err.message : "Bad amount.");
  }
  const f = fetchImpl ? { fetch: fetchImpl } : {};
  const client = CoinGeckoClient.fromEnv(env, f);
  const usdc = (await getTokenPrices(client, [USDC_MINT])).get(USDC_MINT) ?? missing("no_price");
  if (!isFigure(usdc)) throw new PlanError("No USDC price right now. Try again in a minute.");
  const amountUsdc = Number(base) / 1e6;
  // The user's own amount; the USDC price is what turns it into USD for planning the sale.
  const needUsdc = derive([usdc], amountUsdc, "USDC");
  const priceUsd = derive([usdc], amountUsdc * usdc.value, "USD");
  // A charity that only takes SOL: every leg quotes straight into SOL (the most direct route to
  // what it receives), held USDC swaps to SOL too, and the fee is paid in SOL.
  const solGive = !charity.accepts.includes("USDC") && charity.accepts.includes("SOL");
  if (!solGive && !charity.accepts.includes("USDC"))
    throw new PlanError("Pick a charity from the list.");
  // A SOL donation's fee leaves as lamports, so the fee wallet needs no USDC account: the env
  // config alone decides, matching quoteGiveSol (liveFeeConfig would wrongly drop the fee).
  const fee = quoteFee(
    solGive ? feeConfigFromEnv(env) : await liveFeeConfig(env, fetchImpl, client.log),
    "give",
    base,
  );
  const solUsdRaw = solGive
    ? (await getTokenPrices(client, [WRAPPED_SOL_MINT])).get(WRAPPED_SOL_MINT)
    : undefined;
  const solUsd = solUsdRaw && isFigure(solUsdRaw) ? solUsdRaw : undefined;
  if (solGive && !solUsd) throw new PlanError("No SOL price right now. Try again in a minute.");
  if (!solGive) {
    const cover = await coverPlan(
      {
        owner: args.owner,
        currency: args.currency,
        needUsdc,
        priceUsd,
        usdc,
        fee: feeView(fee),
        ...(args.onlyMints ? { onlyMints: args.onlyMints } : {}),
      },
      client,
      env,
      fetchImpl,
    );
    return { kind: "give", charity, amountUsdc, asset: "USDC", payable: true, ...cover };
  }
  const solPrice = solUsd as Figure<number>;
  const lamports = BigInt(Math.max(1, Math.floor((priceUsd.value / solPrice.value) * 1e9)));
  const feeUsdc = feeView(fee).usdc;
  const feeLamports =
    feeUsdc > 0
      ? BigInt(Math.max(1, Math.floor((feeUsdc * usdc.value * 1e9) / solPrice.value)))
      : 0n;

  // The wallet already holds enough SOL: no swaps needed, the donation pays from balance.
  if (!args.onlyMints) {
    let solHeld: bigint | null = null;
    try {
      const r = await rpc<{ value: number }>(
        "getBalance",
        [args.owner, { commitment: "confirmed" }],
        { rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC_URL, log: client.log, ...f },
        { account: args.owner },
      );
      solHeld = BigInt(r.result.value);
    } catch {
      solHeld = null; // Unknown balance: plan the swaps anyway.
    }
    if (solHeld !== null && solHeld >= lamports + feeLamports + SOL_RESERVE_LAMPORTS) {
      return {
        kind: "give",
        charity,
        amountUsdc,
        asset: "SOL",
        solLamports: lamports.toString(),
        payable: true,
        usdcHeld: missing("no_market"),
        needUsdc,
        fee: { ...feeView(fee), paidIn: "SOL" },
        priceLocal: await toFiat(client, priceUsd, args.currency),
        legs: [],
        coveredUsdc: derive([needUsdc, usdc], needUsdc.value + feeUsdc, "USDC"),
        covered: true,
        quotesUnavailable: false,
        balanceStale: false,
        shortfallLocal: missing("no_market"),
        expiresAt: Date.now() + QUOTE_TTL_MS,
        callLog: client.log.toJSON(),
      };
    }
  }

  const cover = await coverPlan(
    {
      owner: args.owner,
      currency: args.currency,
      needUsdc,
      priceUsd,
      usdc,
      fee: feeView(fee),
      ...(args.onlyMints ? { onlyMints: args.onlyMints } : {}),
      solUsd: solUsd as Figure<number>,
    },
    client,
    env,
    fetchImpl,
  );
  return {
    kind: "give",
    charity,
    amountUsdc,
    asset: "SOL",
    solLamports: lamports.toString(),
    payable: true,
    ...cover,
    fee: { ...cover.fee, paidIn: "SOL" },
  };
}

/**
 * Dust sweep: give what the wallet's small leftover tokens are worth, in one plan. Picks the tokens
 * (lib/sweep.ts), sizes the gift from their exit value net of the buffer and any fee, then plans
 * selling only those tokens. USDC already in the wallet is not used.
 */
export async function buildSweepGivePlan(
  args: { owner: string; charityId: string; currency: string },
  env: Env = process.env,
  fetchImpl?: typeof fetch,
): Promise<GivePlanResponse & { sweep: { tokens: number } }> {
  if (!charityById(args.charityId)) throw new PlanError("Pick a charity from the list.");
  const f = fetchImpl ? { fetch: fetchImpl } : {};
  const client = CoinGeckoClient.fromEnv(env, f);
  const jup = jupiterOptionsFromEnv(env, { log: client.log, ...f });
  const holdings = await getHoldings(args.owner, {
    rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC_URL,
    log: client.log,
    ...f,
  });
  const valued = await valueHoldings(client, holdings, { jupiter: jup });
  const picks = pickSweep(
    valued.map((v) => ({
      mint: v.mint,
      class: v.class,
      exitUsd: isFigure(v.exitUsd) ? v.exitUsd.value : 0,
    })),
  );
  if (picks.length === 0)
    throw new PlanError(
      "No small tokens to sweep here: what is left is SOL, a stablecoin, bigger holdings, or tokens with no market.",
    );
  const usdc = (await getTokenPrices(client, [USDC_MINT])).get(USDC_MINT) ?? missing("no_price");
  if (!isFigure(usdc)) throw new PlanError("No USDC price right now. Try again in a minute.");
  const cfg = await liveFeeConfig(env, fetchImpl, client.log);
  const feeBps = quoteFee(cfg, "give", 1_000_000n).bps;
  const exitUsd = picks.reduce((t, p) => t + p.exitUsd, 0);
  const amountUsdc = sweepAmountUsdc(exitUsd, usdc.value, feeBps, BUFFER_PCT, MAX_GIVE_USDC);
  if (amountUsdc < MIN_GIVE_USDC)
    throw new PlanError(
      `Your small tokens add up to less than ${MIN_GIVE_USDC} USDC after fees and price movement, the smallest gift. Nothing to give yet.`,
    );
  const plan = await buildGivePlan(
    { ...args, amountUsdc, onlyMints: picks.map((p) => p.mint) },
    env,
    fetchImpl,
  );
  return { ...plan, sweep: { tokens: picks.length } };
}

export async function buildPlan(
  args: {
    owner: string;
    productId: string;
    denomination: number;
    currency: string;
    country: string;
  },
  env: Env = process.env,
  fetchImpl?: typeof fetch,
): Promise<PlanResponse> {
  const f = fetchImpl ? { fetch: fetchImpl } : {};
  const client = CoinGeckoClient.fromEnv(env, f);
  const catalog = catalogFromEnv(env, f, args.productId);
  const product = await catalog.get(args.country, args.productId, client.log);
  if (!product) throw new PlanError("That product is not available in your country.");
  let option = product.options.find((o) => o.value === args.denomination);
  if (!option) throw new PlanError("Pick one of the listed amounts.");
  // A live range product has no list price: ask the provider for this face value's USDC price.
  if (catalog.live && option.sendValue && option.priceUsdc === undefined && catalog.price) {
    const p = await catalog
      .price(args.country, args.productId, option.value, client.log)
      .catch(() => undefined);
    if (p) option = { ...option, ...p };
  }

  const usdc = (await getTokenPrices(client, [USDC_MINT])).get(USDC_MINT) ?? missing("no_price");
  if (!isFigure(usdc)) throw new PlanError("No USDC price right now. Try again in a minute.");

  let needUsdc: Figure<number>;
  let priceUsd: Figure<number>;
  const livePrice = catalog.live && option.priceUsdc !== undefined && option.priceRef !== undefined;
  if (livePrice && option.priceUsdc !== undefined && option.priceRef) {
    // The merchant's own price; the order created at payment confirms it.
    needUsdc = figure(option.priceUsdc, "USDC", [option.priceRef]);
    priceUsd = derive([needUsdc, usdc], needUsdc.value * usdc.value, "USD");
  } else {
    // Face value converted with CoinGecko exchange rates: an estimate, labelled as such.
    const rates = await getExchangeRates(client);
    const usdRate = rates.value.rates.usd?.value;
    const faceRate = rates.value.rates[product.currency.toLowerCase()]?.value;
    if (!usdRate || !faceRate) throw new PlanError(`No exchange rate for ${product.currency}.`);
    priceUsd = derive([rates], (args.denomination * usdRate) / faceRate, "USD");
    needUsdc = derive([priceUsd, usdc], priceUsd.value / usdc.value, "USDC");
  }
  const fee = quoteFee(
    await liveFeeConfig(env, fetchImpl, client.log),
    "gift",
    toBaseUnits(needUsdc.value),
  );
  const cover = await coverPlan(
    { owner: args.owner, currency: args.currency, needUsdc, priceUsd, usdc, fee: feeView(fee) },
    client,
    env,
    fetchImpl,
  );
  return {
    kind: "gift",
    product,
    denomination: args.denomination,
    option,
    livePrice,
    payable: catalog.live && option.providerId !== undefined,
    ...cover,
  };
}

/** Sells spendable tokens (largest first) until `needUsdc` plus the fee is covered, with buffer. */
async function coverPlan(
  args: {
    owner: string;
    currency: string;
    needUsdc: Figure<number>;
    priceUsd: Figure<number>;
    usdc: Figure<number>;
    fee: FeeView;
    /** Sell only these tokens, and leave the wallet's own USDC out (the dust sweep). */
    onlyMints?: string[];
    /**
     * USD price of SOL: every sale leg then quotes straight into wrapped SOL (the most direct
     * route to what a SOL-only charity receives) instead of into USDC first. Minimum outs are
     * still valued in USDC for the coverage math.
     */
    solUsd?: Figure<number>;
  },
  client: CoinGeckoClient,
  env: Env,
  fetchImpl?: typeof fetch,
): Promise<CoverPlan> {
  const { needUsdc, usdc, fee } = args;
  const f = fetchImpl ? { fetch: fetchImpl } : {};
  const jup = jupiterOptionsFromEnv(env, { log: client.log, ...f });
  const { priceUsd } = args;

  const rpcOpts = { rpcUrl: env.SOLANA_RPC_URL || DEFAULT_RPC_URL, log: client.log, ...f };
  const holdings = await getHoldings(args.owner, rpcOpts);
  // Native SOL is not a token account, so getHoldings leaves it out. A wallet that holds only SOL
  // can still pay: sell SOL above a fee reserve (Jupiter wraps it in the swap). Not in the sweep.
  if (!args.onlyMints) await addNativeSol(args.owner, holdings, rpcOpts);
  const usdcRow = holdings.find((h) => h.mint === USDC_MINT);
  const heldValue = usdcRow ? uiAmount(usdcRow) : 0;
  const holdingsCall = client.log
    .toJSON()
    .filter((e) => e.source === "solana-rpc" && !e.error)
    .at(-1);
  const usdcHeld: Maybe<number> = holdingsCall
    ? figure(heldValue, "USDC", [CallLog.ref(holdingsCall)])
    : missing("upstream_error");

  const valuedAll = await valueHoldings(client, holdings, { jupiter: jup });
  // USDC already in the wallet counts toward the price; only the remainder has to be sold.
  // Credited straight from the RPC token amount: a USD round-trip through two separately fetched
  // USDC prices would inflate or shrink it. Wrapped SOL is never sold into itself.
  const valued = valuedAll.filter(
    (v) => v.mint !== USDC_MINT && !(args.solUsd && v.mint === WRAPPED_SOL_MINT),
  );
  // USDC already in the wallet counts toward the price; only the remainder has to be sold.
  // Credited straight from the RPC token amount: a USD round-trip through two separately fetched
  // USDC prices would inflate or shrink it.
  const usdcHolding = holdings.find((h) => h.mint === USDC_MINT);
  const only = args.onlyMints ? new Set(args.onlyMints) : null;
  let creditUsdc: Figure<number> | null =
    !only && usdcHolding?.balanceRefs?.length
      ? withFreshness(
          figure(uiAmount(usdcHolding), "USDC", usdcHolding.balanceRefs),
          new Date(),
          BALANCE_MAX_AGE_MS,
        )
      : null;
  const goalUsdcEarly = (needUsdc.value + fee.usdc) * (1 + BUFFER_PCT);
  // A SOL give spends held USDC by swapping it straight into SOL: quote that leg now so coverage
  // counts its guaranteed minimum rather than face value, and it leads the leg list. The dust
  // sweep (`onlyMints`) never touches the wallet's USDC. This runs before the thin-token widening
  // decision, which must see the credited amount the swap actually guarantees.
  let usdcSolLeg: PlanLegView | null = null;
  const legQuotedAt: number[] = [];
  if (args.solUsd && !args.onlyMints && creditUsdc && creditUsdc.value > 0) {
    const swapUsdc = Math.min(creditUsdc.value, goalUsdcEarly);
    const swapBase = BigInt(Math.floor(swapUsdc * 1e6));
    if (swapBase > 0n) {
      const startedAt = Date.now();
      try {
        const q = await jupiterQuote(
          {
            inputMint: USDC_MINT,
            outputMint: WRAPPED_SOL_MINT,
            amount: swapBase.toString(),
            mode: "ExactIn",
            slippageBps: SLIPPAGE_BPS,
          },
          jup,
        );
        const min = derive(
          [q.outAmount, args.solUsd, usdc],
          (Number(q.otherAmountThreshold) / 1e9) * (args.solUsd.value / usdc.value),
          "USDC",
        );
        usdcSolLeg = {
          mint: USDC_MINT,
          name: "USD Coin",
          symbol: "USDC",
          amount: swapUsdc,
          rawAmount: swapBase.toString(),
          minUsdc: min,
          outputMint: WRAPPED_SOL_MINT,
          mode: "ExactIn",
        };
        // From here on the held USDC counts as what the swap guarantees, not what it is worth.
        creditUsdc = min;
        legQuotedAt.push(startedAt);
      } catch {
        throw new PlanError("USDC can't be swapped to SOL right now. Try again in a minute.");
      }
    }
  }
  const pool = valued.filter((v) => !only || only.has(v.mint));
  const exitOf = (v: (typeof pool)[number]) => (isFigure(v.exitUsd) ? v.exitUsd.value : 0);
  const spendableUsd = pool
    .filter((v) => v.class === "spendable")
    .reduce((t, v) => t + exitOf(v), 0);
  // When the easy-to-sell holdings fall short, also offer thinly traded ones: each sale is still
  // quoted by Jupiter, so the plan shows what it really fetches. Not in the dust sweep.
  const widen = !only && spendableUsd < (goalUsdcEarly - (creditUsdc?.value ?? 0)) * usdc.value;
  const inputs = pool.map((v) => ({
    mint: v.mint,
    rawAmount: v.rawAmount,
    decimals: v.decimals,
    class: widen && v.class === "thin" ? ("spendable" as const) : v.class,
    exitUsd: exitOf(v),
  }));
  // A holding whose value failed upstream is unknown, not worth zero.
  let quotesUnavailable = valued.some(
    (v) => !isFigure(v.exitUsd) && v.exitUsd.reason === "upstream_error",
  );
  const goalUsdc = (needUsdc.value + fee.usdc) * (1 + BUFFER_PCT);
  const remainingUsdc = Math.max(0, goalUsdc - (creditUsdc?.value ?? 0));

  const quoteLegs = async (legsIn: { mint: string; rawAmount: string }[]) => {
    const out: PlanLegView[] = [];
    const mins: Figure<number>[] = [];
    const failed: string[] = [];
    let upstream = false;
    const quotedAt: number[] = [];
    for (const leg of legsIn) {
      const v = valued.find((x) => x.mint === leg.mint);
      const view: PlanLegView = {
        mint: leg.mint,
        rawAmount: leg.rawAmount,
        amount: v ? uiAmount({ rawAmount: leg.rawAmount, decimals: v.decimals }) : 0,
        minUsdc: missing("no_market"),
      };
      if (v?.name) view.name = v.name;
      if (v?.symbol) view.symbol = v.symbol;
      // Stamp before the request: the quote is at least this fresh, never fresher.
      const startedAt = Date.now();
      try {
        const toSol = args.solUsd !== undefined;
        const q = await jupiterQuote(
          {
            inputMint: leg.mint,
            outputMint: toSol ? WRAPPED_SOL_MINT : USDC_MINT,
            amount: leg.rawAmount,
            mode: "ExactIn",
            slippageBps: SLIPPAGE_BPS,
          },
          jup,
        );
        // SOL legs quote lamports out (9 decimals); value them in USDC for the coverage math.
        const min = toSol
          ? derive(
              [q.outAmount, args.solUsd as Figure<number>, usdc],
              (Number(q.otherAmountThreshold) / 1e9) *
                ((args.solUsd as Figure<number>).value / usdc.value),
              "USDC",
            )
          : derive([q.outAmount], Number(q.otherAmountThreshold) / 1e6, "USDC");
        view.minUsdc = min;
        if (toSol) {
          view.outputMint = WRAPPED_SOL_MINT;
          view.mode = "ExactIn";
        }
        mins.push(min);
        quotedAt.push(startedAt);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (err instanceof JupiterHttpError && err.isNoRoute) {
          view.minUsdc = missing("no_market", [], detail);
          failed.push(leg.mint);
        } else {
          // Outage, rate limit or network error: says nothing about whether the token can be sold.
          view.minUsdc = missing("upstream_error", [], detail);
          upstream = true;
        }
      }
      out.push(view);
    }
    return { out, mins, failed, upstream, quotedAt };
  };

  // Quote, then drop tokens with no route and resize until the quoted minimums cover what the
  // wallet's USDC does not, or the holdings run out. Bounded by a quote budget: if it runs out
  // before the plan is settled, planning is incomplete (like an outage), not a definite shortfall.
  const MAX_QUOTES = 12;
  const excluded = new Set<string>();
  // planSale adds the buffer itself, and its target is in USD.
  let planTarget = (remainingUsdc * usdc.value) / (1 + BUFFER_PCT);
  let legs: PlanLegView[] = [];
  let minOuts: Figure<number>[] = [];
  let quotedAt: number[] = [];
  let bestSum = -1;
  let quotesUsed = 0;
  let settled = remainingUsdc === 0;
  while (!settled && quotesUsed < MAX_QUOTES) {
    const plan = planSale(
      inputs.filter((i) => !excluded.has(i.mint)),
      planTarget,
      BUFFER_PCT,
    );
    if (plan.legs.length === 0) {
      settled = true; // nothing left to sell
      break;
    }
    const batch = plan.legs.slice(0, MAX_QUOTES - quotesUsed);
    const truncated = batch.length < plan.legs.length;
    quotesUsed += batch.length;
    const r = await quoteLegs(batch);
    const sum = r.mins.reduce((t, m) => t + m.value, 0);
    if (sum > bestSum || legs.length === 0) {
      bestSum = sum;
      legs = r.out;
      minOuts = r.mins;
      quotedAt = r.quotedAt;
    }
    for (const m of r.failed) excluded.add(m);
    if (r.upstream) {
      quotesUnavailable = true;
      break;
    }
    if (sum >= remainingUsdc) {
      settled = true;
      break;
    }
    if (r.failed.length === 0 && plan.shortfallUsd > 0 && !truncated) {
      settled = true; // everything spendable is already in
      break;
    }
    if (r.failed.length === 0 || sum > 0) {
      // Quotes came in under the estimate: ask for proportionally more.
      planTarget = planTarget * (sum > 0 ? Math.min(2, (remainingUsdc / sum) * 1.002) : 1.1);
    }
  }
  // /api/swap signs at most MAX_LEGS transactions; a SOL give also needs a slot for the held-USDC
  // leg buildGivePlan may prepend. Keep the largest legs (planSale orders by value) and let the
  // rest count as uncovered, rather than plan swaps the payment endpoint would refuse.
  const legCap = args.solUsd ? MAX_LEGS - 1 : MAX_LEGS;
  if (legs.length > legCap) {
    const kept = legs.slice(0, legCap);
    legs = kept;
    // Quote minimums line up with the legs that quoted successfully, in order.
    minOuts = minOuts.slice(0, kept.filter((l) => isFigure(l.minUsdc)).length);
  }
  // Held USDC swaps to SOL first: it is already the cheapest leg and needs no token sale.
  if (usdcSolLeg) legs = [usdcSolLeg, ...legs];
  const quotedSum = minOuts.reduce((t, m) => t + m.value, 0);
  const haveUsdc = (creditUsdc?.value ?? 0) + quotedSum;
  // Out of quote budget with the price still uncovered: we do not know it is short.
  if (!settled && !quotesUnavailable && haveUsdc < goalUsdc) quotesUnavailable = true;
  // Every wallet balance the plan relies on: the credited USDC and each token it sells. A quote
  // for a token the wallet no longer holds is worthless, so their age matters as much as USDC's.
  const soldBalances: Figure<number>[] = [];
  for (const leg of legs) {
    if (!isFigure(leg.minUsdc)) continue;
    const v = valued.find((x) => x.mint === leg.mint);
    if (v?.balanceRefs?.length) soldBalances.push(figure(uiAmount(v), "token", v.balanceRefs));
  }
  const balances = [...(creditUsdc ? [creditUsdc] : []), ...soldBalances];
  // The plan is only as fresh as its oldest quote; no quotes means nothing to expire. The balances
  // also cap it: past a balance's freshness deadline the plan can no longer be relied on.
  const quoteExpiry = quotesExpireAt([...legQuotedAt, ...quotedAt]) ?? Date.now() + QUOTE_TTL_MS;
  const expiresAt = Math.min(
    quoteExpiry,
    ...balances.map((b) => Date.parse(b.asOf) + BALANCE_MAX_AGE_MS),
  );

  const coveredUsdc: Maybe<number> =
    minOuts.length > 0 || creditUsdc
      ? derive([...balances, ...minOuts], haveUsdc, "USDC")
      : missing("no_market");
  let covered = !quotesUnavailable && isFigure(coveredUsdc) && coveredUsdc.value >= goalUsdc;
  let shortfallLocal: Maybe<number> = missing(quotesUnavailable ? "upstream_error" : "no_market");
  if (!covered && !quotesUnavailable) {
    const shortUsd = derive(
      [needUsdc, usdc, ...(isFigure(coveredUsdc) ? [coveredUsdc] : [])],
      (goalUsdc - (isFigure(coveredUsdc) ? coveredUsdc.value : 0)) * usdc.value,
      "USD",
    );
    shortfallLocal = await toFiat(client, shortUsd, args.currency);
  }
  const priceLocal = await toFiat(client, priceUsd, args.currency);

  // Recheck the balances last: slow valuation or quoting can outlive them. A stale balance means
  // neither "covered" nor "short" is confirmed.
  const checkedAt = new Date();
  const balanceStale = balances.some((b) => withFreshness(b, checkedAt, BALANCE_MAX_AGE_MS).stale);
  if (balanceStale) {
    covered = false;
    shortfallLocal = missing("stale", [], "The wallet balance needs refreshing.");
  } else if (isExpired(expiresAt, checkedAt.getTime())) {
    // Slow quoting can outlive the quotes themselves: an expired plan confirms nothing.
    covered = false;
    shortfallLocal = missing("stale", [], "The quotes expired; refresh them.");
  }

  return {
    usdcHeld,
    needUsdc,
    fee,
    priceLocal,
    legs,
    coveredUsdc:
      isFigure(coveredUsdc) && balanceStale ? { ...coveredUsdc, stale: true } : coveredUsdc,
    covered,
    quotesUnavailable,
    balanceStale,
    shortfallLocal,
    expiresAt,
    callLog: client.log.toJSON(),
  };
}

/** Adds the wallet's native SOL above `SOL_RESERVE_LAMPORTS` as a wrapped-SOL holding. */
async function addNativeSol(
  owner: string,
  holdings: Awaited<ReturnType<typeof getHoldings>>,
  opts: Parameters<typeof getHoldings>[1],
) {
  let lamports: bigint;
  let ref: Awaited<ReturnType<typeof rpc>>["ref"];
  try {
    const r = await rpc<{ value: number }>(
      "getBalance",
      [owner, { commitment: "confirmed" }],
      opts,
      { account: owner },
    );
    lamports = BigInt(r.result.value);
    ref = r.ref;
  } catch {
    return; // Without the balance the plan just leaves SOL out.
  }
  const sellable = lamports - SOL_RESERVE_LAMPORTS;
  if (sellable <= 0n) return;
  // A wallet that also holds wrapped SOL keeps it as its own row: Jupiter would sell native SOL
  // for a wrapped-SOL amount, so the two are not merged.
  if (holdings.some((h) => h.mint === WRAPPED_SOL_MINT)) return;
  holdings.push({
    mint: WRAPPED_SOL_MINT,
    rawAmount: sellable.toString(),
    decimals: 9,
    program: "spl-token",
    balanceRefs: [ref],
  });
}
