// Spend the Bag MCP server (stdio).  Run:  pnpm --filter @long-tail/spend-the-bag mcp
// Reads COINGECKO_API_KEY, SOLANA_RPC_URL, JUPITER_API_KEY and the app's other server settings
// from the environment (.env.local). Never signs: it prepares, the user's wallet signs.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createSpendTheBagServer } from "./mcp-server";

await createSpendTheBagServer().connect(new StdioServerTransport());
