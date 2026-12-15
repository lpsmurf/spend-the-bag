import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "language", { get: () => "en-US" });
    // Keep the Give popup out of the way. The popup tests clear this key themselves.
    if (!sessionStorage.getItem("stb-popup-test"))
      sessionStorage.setItem("stb-give-popup-seen", "1");
  });
});

const GIVE_HREF = "/?intent=give&charity=serbs-for-serbs-baric&amount=10#app";

test("Give popup opens after scrolling, closes with Escape and stays closed this session", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("stb-popup-test")) return;
    sessionStorage.setItem("stb-popup-test", "1");
    sessionStorage.removeItem("stb-give-popup-seen");
  });
  await page.goto("/");
  // The popup only asks once the app has loaded a wallet's holdings, and never over a plan.
  await page.locator("#app").getByRole("button", { name: "Try with a sample wallet" }).click();
  await expect(page.locator('.holdings[data-state="ready"]')).toBeAttached();
  const dialog = page.getByRole("dialog", { name: "Help families in Barič" });
  await expect(dialog).toBeHidden();
  await page.mouse.wheel(0, 1500);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Give to Barič" })).toHaveAttribute(
    "href",
    GIVE_HREF,
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.reload();
  await page.mouse.wheel(0, 1500);
  await page.waitForTimeout(500);
  await expect(dialog).toBeHidden();
});

test("Causes carousel lists the featured campaign and the SOL-accepting organisations", async ({
  page,
}) => {
  await page.goto("/");
  const section = page.locator("#causes");
  await expect(section.getByRole("heading", { name: "Causes on Solana", level: 2 })).toBeVisible();
  await expect(section.getByText("In-app giving for this cause is coming soon.")).toHaveCount(7);
  // Featured campaign plus the six charities built into the app. Off-screen slides are
  // hidden from the accessibility tree, so match the anchors directly rather than by role.
  const giveLinks = section.locator("a", { hasText: "Give in the app" });
  await expect(giveLinks).toHaveCount(7);
  await expect(giveLinks.first()).toHaveAttribute("href", GIVE_HREF);
  await expect(giveLinks.nth(1)).toHaveAttribute(
    "href",
    "/?intent=give&charity=world-aid-network&amount=10#app",
  );
  await expect(giveLinks.nth(2)).toHaveAttribute(
    "href",
    "/?intent=give&charity=rainforest-foundation&amount=10#app",
  );
  await expect(giveLinks.nth(3)).toHaveAttribute("href", "/?intent=give&charity=eff&amount=10#app");
  await expect(giveLinks.nth(4)).toHaveAttribute(
    "href",
    "/?intent=give&charity=nepal-relief&amount=10#app",
  );
  await expect(giveLinks.nth(5)).toHaveAttribute(
    "href",
    "/?intent=give&charity=marine-reef-habitats&amount=10#app",
  );
  await expect(giveLinks.nth(6)).toHaveAttribute(
    "href",
    "/?intent=give&charity=marine-megafauna&amount=10#app",
  );
});

test("the app is on the landing page, with Connect wallet in the header and the hero", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect wallet" })).toHaveCount(3);
  await expect(page.getByRole("link", { name: "Open the app" })).toHaveCount(0);
  const app = page.locator("#app");
  await expect(app.getByRole("heading", { name: "Your bag" })).toBeVisible();
  await app.getByRole("button", { name: "Try with a sample wallet" }).click();
  await expect(app.getByText(/You can spend about/)).toBeVisible();
  await expect(app.getByRole("button", { name: "Give all my dust" })).toBeVisible();
});

test("the FAQ opens", async ({ page }) => {
  await page.goto("/");
  const first = page.locator("details").first();
  await expect(first).not.toHaveAttribute("open", "");
  await first.locator("summary").click();
  await expect(first).toHaveAttribute("open", "");
});

test("a link with a give choice fills the form on the landing page", async ({ page }) => {
  await page.goto("/?intent=give&charity=serbs-for-serbs-baric&amount=7");
  await expect(page).toHaveURL(/\/\?intent=give/);
  await page.locator("#app").getByRole("button", { name: "Try with a sample wallet" }).click();
  await expect(page.locator("section.give select")).toHaveValue("serbs-for-serbs-baric");
  await expect(page.locator("section.give").getByLabel("Other amount (USDC)")).toHaveValue("7");
});

test("old /app links land on the landing page with the query kept", async ({ page }) => {
  await page.goto("/app?intent=give&charity=serbs-for-serbs-baric&amount=10");
  await expect(page).toHaveURL(/\/\?intent=give&charity=serbs-for-serbs-baric&amount=10$/);
  await expect(page.locator("#app")).toBeVisible();
});

test("Connect wallet is visible without scrolling on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(
    page.locator("header").getByRole("button", { name: "Connect wallet" }),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("one click gives all the small tokens, and only those", async ({ page }) => {
  await page.goto("/");
  await page.locator("#app").getByRole("button", { name: "Try with a sample wallet" }).click();
  const give = page.locator("section.give");
  await give.getByRole("button", { name: "Give all my dust" }).click();
  await expect(give.getByText("Dust sweep: sells 1 small token")).toBeVisible();
  // Only the small liquid token is sold; ALPHA (bigger) and the wallet's USDC are left alone.
  await expect(give.getByText(/Sell 400,000 PEBBLE for at least/)).toBeVisible();
  await expect(give.getByText(/ALPHA for at least/)).toHaveCount(0);
  await expect(give.getByText(/used first/)).toHaveCount(0);
  await expect(give.getByText(/To Serbs for Serbs/)).toBeVisible();
});
