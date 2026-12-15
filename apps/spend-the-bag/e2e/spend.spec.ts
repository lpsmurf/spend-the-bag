import { expect, type Page, test } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  // The demo catalog follows the browser's region; pin it.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "language", { get: () => "en-US" });
    // The app is on the landing page: keep its donation popup out of these tests.
    sessionStorage.setItem("stb-give-popup-seen", "1");
  });
});

const openSample = async (page: Page) => {
  await page.goto("/");
  await expect(page.getByText("Connect your wallet to see")).toBeVisible();
  await page.getByRole("button", { name: "Try with a sample wallet" }).click();
};

test("sample wallet: values, classifies, cites, re-prices and plans a card", async ({ page }) => {
  await openSample(page);
  await expect(page.getByText("Sample wallet, read-only.")).toBeVisible();
  const total = page.getByRole("heading", { name: /You can spend about \$/ });
  await expect(total).toBeVisible();

  const rows = page.locator("ul.rows > li");
  await expect(
    rows.filter({ hasText: "Alpha" }).getByText("Can spend", { exact: true }),
  ).toBeVisible();
  await expect(
    rows.filter({ hasText: "Thin Coin" }).getByText("Hard to sell", { exact: true }),
  ).toBeVisible();
  await expect(
    rows.filter({ hasText: "0.001" }).getByText("Too small to sell alone", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-attribution]")).toContainText("CoinGecko API");

  // Every figure opens the call behind it.
  await total.getByLabel("Show where this number comes from").click();
  await expect(total.getByText(/coingecko|jupiter/i).first()).toBeVisible();

  // A plan sells the liquid token, never the thin one, and keeps payment off for the demo.
  await page.getByRole("button", { name: "See what to sell" }).click();
  await expect(page.getByText(/costs about/)).toBeVisible();
  await expect(page.locator("#app").getByText(/Sell .* ALPHA for at least/)).toBeVisible();
  await expect(page.getByText(/Sell .* THIN/)).toHaveCount(0);
  await expect(page.getByText(/That covers it/)).toBeVisible();
  await expect(page.getByText(/Payment opens once the live card catalog/)).toBeVisible();

  // Nothing scrolls sideways, on desktop or phone.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByLabel(/Show in/).selectOption("EUR");
  await expect(page.getByRole("heading", { name: /You can spend about .*€/ })).toBeVisible();
});

test("shows a clear error and recovers when the server fails", async ({ page }) => {
  let fail = true;
  await page.route("**/api/holdings**", (route) =>
    fail
      ? route.fulfill({ status: 502, json: { error: "Prices are not available right now." } })
      : route.continue(),
  );
  await openSample(page);
  await expect(page.locator(".error-box")).toContainText("Prices are not available right now.");
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: /You can spend about/ })).toBeVisible();
});

test("an empty wallet says so", async ({ page }) => {
  const none = { kind: "missing", reason: "no_price", sources: [] };
  await page.route("**/api/holdings**", (route) =>
    route.fulfill({
      json: {
        owner: "x",
        currency: "USD",
        asOf: new Date().toISOString(),
        rows: [],
        totals: { all: none, spendable: none },
        callLog: [],
      },
    }),
  );
  await openSample(page);
  await expect(page.getByText("This wallet has no tokens yet.")).toBeVisible();
});

test("a card provider outage keeps the wallet view usable", async ({ page }) => {
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({
      status: 502,
      json: { error: "The card provider is not answering right now." },
    }),
  );
  await openSample(page);
  await expect(page.getByRole("heading", { name: /You can spend about/ })).toBeVisible();
  await expect(page.getByText("The card provider is not answering right now.")).toBeVisible();
});

test("the card plan shows the service fee as its own line", async ({ page }) => {
  await openSample(page);
  const spend = page.locator("section.buy").filter({ hasText: "Spend it" });
  await spend.getByRole("button", { name: "See what to sell" }).click();
  await expect(spend.getByText(/costs about/)).toBeVisible();
  await expect(spend.getByText(/Service fee: \d+\.\d{2} USDC \(5%\)/)).toBeVisible();
});

test("give: registry charity, exact amount, fee on top, stops at the sign step", async ({
  page,
}) => {
  await openSample(page);
  const give = page.locator("section.give");
  await expect(give.getByRole("heading", { name: "Give it" })).toBeVisible();
  // Who receives the money, and the charity's own page, before anything is planned.
  await expect(give.getByText(/Receives the money: Serbs for Serbs/)).toBeVisible();
  await expect(give.getByText("B2PmnxdL6n3aMBdBEKq23j8m2oSGeWSuw6q2Zp2Bj4ZL")).toBeVisible();
  await expect(give.getByRole("link", { name: "The charity's own page" })).toHaveAttribute(
    "href",
    /^https:\/\/serbsforserbs\.org\//,
  );
  // Recipients come only from the list: there is no address field.
  await expect(give.getByRole("textbox")).toHaveCount(0);
  await give.getByRole("button", { name: "10 USDC" }).click();
  await give.getByRole("button", { name: "Preview this donation" }).click();
  await expect(give.getByText("To Serbs for Serbs (Srbi za Srbe): 10.00 USDC")).toBeVisible();
  await expect(give.getByText(/Service fee: 0\.15 USDC \(1\.5%\)\. Added on top/)).toBeVisible();
  await expect(give.getByText("Total from your wallet: 10.15 USDC")).toBeVisible();
  await expect(give.getByText(/That covers it/)).toBeVisible();
  // The sample wallet is read-only: the flow stops where the wallet would sign.
  await expect(give.getByText(/Connect your wallet to give/)).toBeVisible();
  // No earnings or price talk anywhere in the section.
  await expect(give.getByText(/earn|profit|return|price will/i)).toHaveCount(0);
});

test("give: a SOL-only charity plans a swap into SOL for the charity's wallet", async ({
  page,
}) => {
  await page.goto("/?intent=give&charity=world-aid-network&amount=10");
  await page.getByRole("button", { name: "Try with a sample wallet" }).click();
  const give = page.locator("section.give");
  await expect(give.getByText(/Receives the money: World Aid Network/)).toBeVisible();
  await give.getByRole("button", { name: "Preview this donation" }).click();
  // $10 at the mocked $150/SOL: the charity receives lamports and the fee is paid in SOL.
  await expect(give.getByText(/To World Aid Network:.*0\.0667 SOL \(10\.00 USDC\)/)).toBeVisible();
  await expect(give.getByText(/Service fee: 0\.15 USDC \(1\.5%\), paid in SOL\./)).toBeVisible();
  // Held USDC and sold tokens each swap straight into SOL: the most direct route.
  await expect(give.getByText(/Swap 3 USDC into SOL, at least .* in value/)).toBeVisible();
  await expect(give.getByText(/Swap .*ALPHA into SOL, at least .* in value/)).toBeVisible();
  await expect(give.getByText(/Connect your wallet to give/)).toBeVisible();
});

test("the DUST points page makes no promise of value and asks for a wallet", async ({ page }) => {
  await page.goto("/points");
  await expect(page.getByText(/Points for using Spend the Bag; no promise of value/)).toBeVisible();
  await expect(page.getByText("Connect your wallet to see its points.")).toBeVisible();
});

test("a link from an agent prefills a donation: currency, charity and amount", async ({ page }) => {
  await page.goto("/?intent=give&currency=EUR&charity=serbs-for-serbs-baric&amount=7");
  await page.getByRole("button", { name: "Try with a sample wallet" }).click();
  const give = page.locator("section.give");
  await expect(give.getByLabel("Other amount (USDC)")).toHaveValue("7");
  await expect(page.getByLabel(/Show in/)).toHaveValue("EUR");
  await give.getByRole("button", { name: "Preview this donation" }).click();
  await expect(give.getByText("To Serbs for Serbs (Srbi za Srbe): 7.00 USDC")).toBeVisible();
  // The link only fills the form: nothing is signed, and the sample wallet cannot pay.
  await expect(give.getByText(/Connect your wallet to give/)).toBeVisible();
});

test("a link from an agent prefills a card, and a bad link is ignored", async ({ page }) => {
  await page.goto("/?intent=buy&country=US&product=demo-amazon-usd&denomination=25");
  await page.getByRole("button", { name: "Try with a sample wallet" }).click();
  const spend = page.locator("section.buy").filter({ hasText: "Spend it" });
  await expect(spend.getByRole("button", { name: /\$25\.00/ })).toHaveClass(/on/);
  await page.goto("/?intent=give&charity=B2PmnxdL6n3aMBdBEKq23j8m2oSGeWSuw6q2Zp2Bj4ZL&amount=7");
  await page.getByRole("button", { name: "Try with a sample wallet" }).click();
  await expect(page.locator("section.give").getByLabel("Other amount (USDC)")).toHaveValue("5");
});

test("a link to a product that is gone asks for an explicit choice", async ({ page }) => {
  await page.goto("/?intent=buy&country=US&product=demo-gone-usd&denomination=25");
  await page.getByRole("button", { name: "Try with a sample wallet" }).click();
  const spend = page.locator("section.buy").filter({ hasText: "Spend it" });
  await expect(spend.getByText("That product isn't available")).toBeVisible();
  await expect(spend.locator(".chip.on")).toHaveCount(0);
  await expect(spend.getByRole("button", { name: "See what to sell" })).toBeDisabled();
});
