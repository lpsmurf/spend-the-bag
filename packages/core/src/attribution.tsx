/**
 * CoinGecko attribution (constitution IV), per https://brand.coingecko.com/resources/attribution-guide.
 * Place it next to the data it credits. Logos from the brand kit can be added via `logo`.
 */
import type { ReactNode } from "react";

export type AttributionVariant = "market" | "onchain" | "both";

export const COINGECKO_API_URL = "https://www.coingecko.com/en/api";
export const GECKOTERMINAL_URL = "https://www.geckoterminal.com";

export interface CoinGeckoAttributionProps {
  variant?: AttributionVariant;
  className?: string;
  /** Optional unaltered brand-kit logo element, rendered inside the link. */
  logo?: ReactNode;
}

export function CoinGeckoAttribution({
  variant = "market",
  className,
  logo,
}: CoinGeckoAttributionProps) {
  return (
    <p className={className} data-attribution={variant}>
      {variant !== "onchain" && (
        <span>
          Data by{" "}
          <a href={COINGECKO_API_URL} target="_blank" rel="noopener noreferrer">
            {logo ?? "CoinGecko API"}
          </a>
        </span>
      )}
      {variant === "both" && " · "}
      {variant !== "market" && (
        <span>
          On-chain data provided by{" "}
          <a href={GECKOTERMINAL_URL} target="_blank" rel="noopener noreferrer">
            GeckoTerminal
          </a>
        </span>
      )}
    </p>
  );
}
