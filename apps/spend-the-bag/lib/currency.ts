/** Currencies offered in the picker. All are CoinGecko `vs_currencies`. */
export const CURRENCIES = [
  "EUR",
  "USD",
  "GBP",
  "NGN",
  "PHP",
  "MYR",
  "INR",
  "BRL",
  "IDR",
  "MXN",
  "TRY",
  "ZAR",
  "JPY",
  "KRW",
  "VND",
  "THB",
  "ARS",
  "CAD",
  "AUD",
  "CHF",
] as const;

const BY_REGION: Record<string, string> = {
  US: "USD",
  GB: "GBP",
  NG: "NGN",
  PH: "PHP",
  MY: "MYR",
  IN: "INR",
  BR: "BRL",
  ID: "IDR",
  MX: "MXN",
  TR: "TRY",
  ZA: "ZAR",
  JP: "JPY",
  KR: "KRW",
  VN: "VND",
  TH: "THB",
  AR: "ARS",
  CA: "CAD",
  AU: "AUD",
  CH: "CHF",
};

const EURO = new Set([
  "AT",
  "BE",
  "HR",
  "CY",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PT",
  "SK",
  "SI",
  "ES",
]);

/** Picks a currency from a BCP 47 locale such as `es-ES` or `en-NG`. Defaults to USD. */
export function currencyForLocale(locale: string | undefined): string {
  const region = locale?.split(/[-_]/)[1]?.toUpperCase();
  if (!region) return "USD";
  if (EURO.has(region)) return "EUR";
  return BY_REGION[region] ?? "USD";
}
