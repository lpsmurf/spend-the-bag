/** Shape of CoinGecko `GET /exchange_rates` (rates against BTC). */
export interface ExchangeRates {
  rates: Record<string, { name: string; unit: string; value: number; type: string }>;
}

/** Converts a USD amount to `currency` using BTC-based rates. Pure. */
export function usdTo(amountUsd: number, currency: string, rates: ExchangeRates): number {
  const code = currency.toLowerCase();
  const usd = rates.rates.usd?.value;
  const target = rates.rates[code]?.value;
  if (usd === undefined || usd === 0) throw new Error("Exchange rates have no USD rate.");
  if (target === undefined) throw new Error(`Unsupported currency: ${currency}`);
  return (amountUsd * target) / usd;
}

export function formatMoney(amount: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amount);
}
