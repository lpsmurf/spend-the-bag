import { expect, test } from "@playwright/test";

/**
 * The live card catalog, served by the mocked Cryptorefills MCP server (e2e/mocks.mjs). The sample
 * wallet is read-only, so the page stops where a wallet would sign; the order routes are checked
 * directly. No order is real and nothing is signed.
 */

const SAMPLE = "AzobjEFXRyaE4BkSyiFwsq3BCU2mRqp4HNTS98aE9M1S";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "language", { get: () => "en-US" });
    sessionStorage.setItem("stb-give-popup-seen", "1");
  });
});

test("plans a live card at the provider's own price", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Try with a sample wallet" }).click();
  const spend = page.locator("section.buy").filter({ hasText: "Spend it" });
  await expect(spend.getByRole("option", { name: "Steam · Gift card" })).toBeAttached();
  await expect(spend.getByText(/demo catalog/i)).toHaveCount(0);
  await spend.getByRole("button", { name: "$10.00" }).click();
  await spend.getByRole("button", { name: "See what to sell" }).click();
  await expect(spend.getByText(/costs about/)).toContainText("10.20 USDC");
  await expect(spend.getByText(/Estimated from exchange rates/)).toHaveCount(0);
  await expect(spend.getByText(/Connect your wallet to pay/)).toBeVisible();

  // A range card has no list price: the plan asks the provider for this face value.
  await spend.locator("select").selectOption({ label: "Amazon.com · Gift card" });
  await spend.getByRole("button", { name: "$25.00" }).click();
  await spend.getByRole("button", { name: "See what to sell" }).click();
  await expect(spend.getByText(/costs about/)).toContainText("25.93 USDC");
});

test("quote creates the order and returns an unsigned payment; status reads it with its token", async ({
  request,
}) => {
  const res = await request.post("/api/order/quote", {
    data: {
      owner: SAMPLE,
      country: "US",
      productId: "cr:US:Steam:USD",
      value: 2,
      email: "e2e@example.com",
      planUsdc: 2.04,
    },
  });
  const q = await res.json();
  expect(q.error).toBeUndefined();
  expect(q.orderId).toBe("3f0e4c1a-2b5d-4e6f-8a9b-0c1d2e3f4a5b");
  expect(q.amountUsdc.value).toBe(2.04);
  expect(q.amountUsdc.sources[0].endpoint).toBe("mcp:createOrder");
  expect(q.tx.summary).toMatch(/Your wallet pays the Solana network fee/);
  expect(JSON.stringify(q.callLog)).not.toContain("e2e@example.com");
  expect(JSON.stringify(q.callLog)).not.toContain(q.orderToken);

  const status = await (
    await request.get(`/api/order/${q.orderId}?ot=${encodeURIComponent(q.orderToken)}`)
  ).json();
  expect(status).toMatchObject({
    status: "completed",
    deliveries: [{ brand_name: "Steam", voucher_code: "E2E-CODE-1234" }],
  });
  const noToken = await request.get(`/api/order/${q.orderId}`);
  expect(noToken.status()).toBe(400);
});
