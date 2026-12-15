import { SITE_URL } from "./links";

/** Single source for the "Use it from Claude" section. Taken from the MCP README on spend-the-bag-mcp. */

const SERVER_DIR = "/path/to/long-tail/apps/spend-the-bag";
const KEYCHAIN_ENV = `COINGECKO_API_KEY="$(security find-generic-password -s COINGECKO_API_KEY -a "$USER" -w)"`;
const RUN = `${KEYCHAIN_ENV} pnpm --dir ${SERVER_DIR} mcp`;

export const CLAUDE_CODE_COMMAND = `claude mcp add spend-the-bag -- sh -c '${RUN}'`;

export const CLAUDE_DESKTOP_JSON = JSON.stringify(
  { mcpServers: { "spend-the-bag": { command: "sh", args: ["-c", RUN] } } },
  null,
  2,
);

export const OTHER_CLIENTS_ENV = `# Required
COINGECKO_API_KEY=<your CoinGecko Pro key>
# Optional
SOLANA_RPC_URL=
JUPITER_API_KEY=
FEE_WALLET=
APP_REFERENCE=
CRYPTOREFILLS_CATALOG=

# Start the server (stdio)
pnpm --dir ${SERVER_DIR} mcp`;

export interface McpBlock {
  label: string;
  code: string;
  copyLabel: string;
}

export interface McpTab {
  id: string;
  label: string;
  intro: string;
  blocks: McpBlock[];
}

export const MCP_TABS: McpTab[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    intro:
      "Run this once. It reads your key from the macOS Keychain when the server starts, so the key is never written to a file.",
    blocks: [{ label: "Terminal", code: CLAUDE_CODE_COMMAND, copyLabel: "Copy command" }],
  },
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    intro: "Add this to claude_desktop_config.json, then restart Claude Desktop.",
    blocks: [
      { label: "claude_desktop_config.json", code: CLAUDE_DESKTOP_JSON, copyLabel: "Copy JSON" },
    ],
  },
  {
    id: "other",
    label: "Other clients",
    intro:
      "On another system or in another MCP client, set these in the environment of the server process. Use SOLANA_RPC_URL for a busy wallet, because the public endpoint rate-limits.",
    blocks: [
      {
        label: "Environment and start command",
        code: OTHER_CLIENTS_ENV,
        copyLabel: "Copy settings",
      },
    ],
  },
];

export const MCP_STEPS = [
  "Clone the repo.",
  "Run pnpm install.",
  "Add the server to Claude with the command below.",
];

export const MCP_TOOLS: { name: string; args: string; does: string }[] = [
  {
    name: "get_balance",
    args: "wallet, currency?",
    does: "Holdings in local money, each marked spendable, thin, dust or no market, with totals.",
  },
  {
    name: "find_dust",
    args: "wallet, currency?",
    does: "The dust and thin tokens and what they return after slippage.",
  },
  {
    name: "get_swap_quote",
    args: "inputMint, amount, wallet?, outputMint?",
    does: "A Jupiter quote with minimum out and price impact.",
  },
  {
    name: "list_services",
    args: "country?, kind?",
    does: "Gift cards, top-ups and eSIMs. Says when it is the demo catalog.",
  },
  {
    name: "list_charities",
    args: "none",
    does: "The charities that can receive, with their wallets and sources.",
  },
  {
    name: "plan_purchase",
    args: "wallet, productId, amount, ...",
    does: "Which tokens to sell, the quotes, the fee and the total.",
  },
  {
    name: "plan_donation",
    args: "wallet, charityId, amount, ...",
    does: "The same for a donation. The fee is added on top.",
  },
  {
    name: "prepare_purchase",
    args: "same as plan_purchase, includeUnsigned?",
    does: "A link to the app with the plan filled in. includeUnsigned adds the unsigned swap transactions.",
  },
  {
    name: "prepare_donation",
    args: "same as plan_donation, includeUnsigned?",
    does: "A link to the app with the donation filled in. includeUnsigned adds the unsigned transactions.",
  },
  { name: "get_receipt", args: "signature", does: "Checks a payment or donation on chain." },
  { name: "get_dust_points", args: "wallet", does: "The DUST points a wallet has earned." },
];

export interface ChatTurn {
  who: "You" | "Claude";
  tools?: string[];
  text: string;
}

export const MCP_EXAMPLE: ChatTurn[] = [
  {
    who: "You",
    text: "I have some leftover tokens in 9Wz...WWM. What are they worth in euros, and is any of it dust?",
  },
  {
    who: "Claude",
    tools: ["get_balance", "find_dust"],
    text: "About 305 EUR in total, 290 EUR of it spendable. Two tokens are dust or thin: THIN is hard to sell (about 70% of its value after slippage) and DUST is worth under a cent.",
  },
  { who: "You", text: "Give 10 USDC of it to the charity." },
  {
    who: "Claude",
    tools: ["list_charities", "plan_donation", "prepare_donation"],
    text: `Serbs for Serbs, campaign "For Barič". Sell about 20.9 ALPHA for at least 10.15 USDC, 0.15 USDC fee on top, 10.15 USDC total. Open ${SITE_URL}/?intent=give&charity=serbs-for-serbs-baric&amount=10 and approve in your wallet. I have not signed or sent anything.`,
  },
  { who: "You", text: "Done. (signature) Did it go through?" },
  {
    who: "Claude",
    tools: ["get_receipt", "get_dust_points"],
    text: "Confirmed: 10.00 USDC to Serbs for Serbs, 1,000 DUST points.",
  },
];
