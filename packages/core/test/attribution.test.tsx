import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CoinGeckoAttribution } from "../src";

describe("CoinGeckoAttribution", () => {
  it("market variant credits CoinGecko with a link to the API page", () => {
    const html = renderToStaticMarkup(<CoinGeckoAttribution />);
    expect(html).toContain("Data by <a");
    expect(html).toContain(">CoinGecko API</a>");
    expect(html).toContain('href="https://www.coingecko.com/en/api"');
    expect(html).not.toContain("GeckoTerminal");
  });

  it("both variant also credits GeckoTerminal", () => {
    const html = renderToStaticMarkup(<CoinGeckoAttribution variant="both" />);
    expect(html).toContain("On-chain data provided by");
    expect(html).toContain('href="https://www.geckoterminal.com"');
  });
});
