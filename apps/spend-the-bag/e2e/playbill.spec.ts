import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "language", { get: () => "en-US" });
    if (!sessionStorage.getItem("stb-popup-test"))
      sessionStorage.setItem("stb-give-popup-seen", "1");
  });
});

test("the landing page renders the playbill chapters, Fairy Dust mascot, and interactive sample bag", async ({
  page,
}) => {
  await page.goto("/");

  // The landing page is the live site: crawlers may index it.
  await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0);

  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Turn leftover Solana tokens into gift cards",
  );
  await expect(page.getByRole("button", { name: "Connect wallet" })).toHaveCount(3);

  // Both Fairy Dust 1930s mascot illustrations load cleanly.
  const heroMascot = page.locator('img[src*="fairy-dust-hero"]');
  const companionMascot = page.locator('img[src*="fairy-dust-companion"]');
  await expect(heroMascot).toBeVisible();
  await expect(companionMascot).toBeVisible();
  expect(await heroMascot.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  // Embedded interactive bag console works end-to-end with sample wallet.
  const app = page.locator("#app");
  await expect(app.getByRole("heading", { name: "Your bag" })).toBeVisible();
  await app.getByRole("button", { name: "Try with a sample wallet" }).click();
  await expect(app.getByText(/You can spend about/)).toBeVisible();
  await expect(app.getByRole("button", { name: "Give all my dust" })).toBeVisible();

  // Causes deep-links open the app on this page.
  const giveLinks = page.locator("#causes").locator("a", { hasText: "Give in the app" });
  await expect(giveLinks).toHaveCount(7);
  await expect(giveLinks.first()).toHaveAttribute(
    "href",
    "/?intent=give&charity=serbs-for-serbs-baric&amount=10#app",
  );

  // FAQ disclosure and MCP tabs remain keyboard/click operable.
  const firstFaq = page.locator("#faq details").first();
  await expect(firstFaq).not.toHaveAttribute("open", "");
  await firstFaq.locator("summary").click();
  await expect(firstFaq).toHaveAttribute("open", "");

  const desktopTab = page.getByRole("tab", { name: "Claude Desktop" });
  await desktopTab.click();
  await expect(desktopTab).toHaveAttribute("aria-selected", "true");

  // CoinGecko and GeckoTerminal attributions are visible.
  await expect(page.getByRole("link", { name: "Data provided by CoinGecko" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "On-chain data provided by GeckoTerminal" }),
  ).toBeVisible();

  // Zero horizontal overflow on desktop.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("the landing page fits 375px phone viewport without horizontal overflow and supports deep-link prefill", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/?intent=give&charity=serbs-for-serbs-baric&amount=7");
  await expect(
    page.locator("header").getByRole("button", { name: "Connect wallet" }),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await page.locator("#app").getByRole("button", { name: "Try with a sample wallet" }).click();
  await expect(page.locator("section.give select")).toHaveValue("serbs-for-serbs-baric");
  await expect(page.locator("section.give").getByLabel("Other amount (USDC)")).toHaveValue("7");
});
