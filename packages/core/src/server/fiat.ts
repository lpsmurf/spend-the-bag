import { type ExchangeRates, usdTo } from "../fiat";
import { derive, type Figure, figure } from "../figure";
import { type CoinGeckoClient, TTL } from "./coingecko";

export async function getExchangeRates(client: CoinGeckoClient): Promise<Figure<ExchangeRates>> {
  const { data, ref } = await client.get<ExchangeRates>("/exchange_rates", {}, {}, TTL.rates);
  return figure(data, "rates", [ref]);
}

/** Converts a USD figure to `currency`, grounded in `/exchange_rates` (specs/000-core US3). */
export async function toFiat(
  client: CoinGeckoClient,
  usd: Figure<number>,
  currency: string,
): Promise<Figure<number>> {
  if (usd.unit !== "USD") throw new Error(`toFiat expects a USD figure, got ${usd.unit}`);
  const rates = await getExchangeRates(client);
  return derive([usd, rates], usdTo(usd.value, currency, rates.value), currency.toUpperCase());
}

/** Task 000 T009: codes from `/simple/supported_vs_currencies`, cached for a day. */
export async function supportedCurrencies(client: CoinGeckoClient): Promise<Figure<string[]>> {
  const { data, ref } = await client.get<string[]>(
    "/simple/supported_vs_currencies",
    {},
    {},
    TTL.history,
  );
  return figure(data, "codes", [ref]);
}
