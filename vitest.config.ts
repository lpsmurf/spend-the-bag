import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Next's "server-only" guard throws outside the react-server condition; tests run server code directly.
    alias: { "server-only": fileURLToPath(new URL("./test-support/empty.ts", import.meta.url)) },
  },
  test: {
    include: ["packages/*/test/**/*.test.{ts,tsx}", "apps/*/test/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
