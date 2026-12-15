import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * End-to-end tests on recorded mock data: the built app runs with every upstream answered by
 * e2e/mocks.mjs (see e2e/intercept.mjs), so no key or network is needed. Each screen size gets its
 * own server and sample wallet, so the per-wallet rate limit holds as it would in production.
 */
const server = (port: number, wallet: string, extra: Record<string, string> = {}) => ({
  command: `pnpm exec next start -p ${port}`,
  url: `http://localhost:${port}`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    NODE_OPTIONS: `--import ${root}e2e/intercept.mjs`,
    E2E_MOCKS: fileURLToPath(new URL("./e2e/mocks.mjs", import.meta.url)),
    COINGECKO_API_KEY: "e2e-not-a-key",
    JUPITER_API_KEY: "e2e-not-a-key",
    SOLANA_RPC_URL: "https://rpc.e2e.test",
    SAMPLE_WALLET_ADDRESS: wallet,
    // Public addresses only: a fee wallet turns the fee line on.
    FEE_WALLET: "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7",
    // Each spec file shares one sample wallet across its tests; the production per-wallet
    // limit (10/min) would 429 the later tests, so e2e gets headroom.
    HOLDINGS_WALLET_PER_MINUTE: "60",
    ...extra,
  },
});

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: { trace: "off" },
  projects: [
    {
      name: "desktop",
      testIgnore: /landing\.spec|live\.spec/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3401" },
    },
    {
      name: "mobile",
      testIgnore: /landing\.spec|live\.spec/,
      use: { ...devices["Pixel 7"], baseURL: "http://localhost:3402" },
    },
    {
      name: "landing-desktop",
      testMatch: /landing\.spec/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3403" },
    },
    {
      name: "landing-mobile",
      testMatch: /landing\.spec/,
      use: { ...devices["Pixel 7"], baseURL: "http://localhost:3404" },
    },
    {
      name: "live-catalog",
      testMatch: /live\.spec/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3405" },
    },
  ],
  webServer: [
    server(3401, "AzobjEFXRyaE4BkSyiFwsq3BCU2mRqp4HNTS98aE9M1S"),
    server(3402, "ABytMySviqganXkCUAqNNmHXA483JGvdhzTBqWHwScQ1"),
    // The landing page checks the sample wallet too: its own servers keep it out of the app's budget.
    server(3403, "7cVfgArCheMR6Cs4t6vz5rfnqd56vZq4ndaBrY5xkxXy"),
    server(3404, "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH"),
    // The live card catalog, answered by the mocked Cryptorefills MCP server.
    server(3405, "AzobjEFXRyaE4BkSyiFwsq3BCU2mRqp4HNTS98aE9M1S", { CRYPTOREFILLS_CATALOG: "live" }),
  ],
});
