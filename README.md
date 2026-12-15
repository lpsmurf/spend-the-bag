<div align="center">

<img src="./assets/hero.svg" alt="Spend the Bag, part of Long Tail" width="100%" />

<img src="./assets/fairy-dust-hero.jpg" alt="Fairy Dust, the mascot" width="150" />

# Spend the Bag

**Turn leftover Solana tokens into gift cards, phone top-ups and eSIMs, with the real value of each token shown first.**

<sub>Consumer track · Long Tail hackathon (CoinGecko API x Superteam)</sub>

**[Live](https://spendthebag.hfsp.cloud)** · **[Code](https://github.com/lpsmurf/spend-the-bag)** · **Demo video (3 min max):** coming soon

<img src="./docs/assets/screen-hero.png" alt="Spend the Bag: headline, Fairy Dust and the live bag console" width="100%" />

<img src="./docs/assets/screen-causes.png" alt="Causes on Solana carousel" width="49%" />
<img src="./docs/assets/screen-how.png" alt="How it works in three acts" width="49%" />

</div>

> **What is real.** Prices, valuation and the plan come from live CoinGecko and Jupiter calls.
> Card payment needs `CRYPTOREFILLS_CATALOG=live`; without it the app shows a demo list and
> payment stays off. No real gift-card purchase has been confirmed end to end yet.

## What it does
You connect a Solana wallet, or try a public sample wallet without one. Every token in it is valued
in your own currency from CoinGecko, and labelled by what you can really do with it: spend it, hard to
sell, dust, or no market. Pick a gift card, phone top-up or eSIM, and the app proposes which tokens to
sell, with a live Jupiter quote for each and what is left over. Approve the swaps and the USDC payment
in your wallet, and the card arrives on screen and by email.

Demo script for the video: [DEMO.md](DEMO.md). Stories and acceptance tests:
`specs/001-spend-the-bag/spec.md`.

## Setup
Requirements: Node 22.18+, pnpm 10, a CoinGecko Pro API key (Analyst plan or higher).

```bash
pnpm install
cp .env.example apps/spend-the-bag/.env.local   # fill in COINGECKO_API_KEY and the other values
pnpm --filter @long-tail/spend-the-bag dev
```

Open http://localhost:3000. Tests run offline: `pnpm test`.

## Environment
See `.env.example`. Every key is read on the server only and never reaches the browser.

## How CoinGecko API is used
| Endpoint | What it powers |
|---|---|
| `GET /onchain/wallets/{address}/balances?networks=solana&sort=value_usd_desc&per_page=100` | Every token in the wallet with its amount, price, value and pool reserve (paged, one logged call per page) |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Price of a token the wallet call has no price for, and of USDC when quoting |
| `GET /onchain/networks/solana/tokens/multi/{addresses}?include=top_pools` | Names, logos and top-pool liquidity when the wallet call has no reserve, which decide "Can spend" vs "Hard to sell" |
| `GET /exchange_rates` | Showing every amount in the visitor's own currency |

Every figure on screen links to the endpoint and time that produced it.

## How Solana is used
- The visitor connects a wallet (Phantom, Solflare, Backpack via Wallet Adapter).
- The server reads the wallet's balances from CoinGecko's wallet endpoint. If CoinGecko is down, the app says holdings are unavailable instead of guessing.
- Paying for a card takes up to two approvals: a Jupiter swap approval only when the wallet lacks
  enough USDC (it swaps the chosen tokens to USDC), then the USDC payment approval. A wallet
  that already holds enough USDC approves once. The server checks and creates the order through
  Cryptorefills' public MCP server, then builds a plain USDC `TransferChecked` (with compute budget,
  and an idempotent account creation if the order's address has no USDC account) to the order's
  payment address for its exact amount. The wallet signs it and pays the small SOL network fee; the
  app's server sends it. The app never holds a private key, and orders are capped at 50 USDC.
  When a service fee or the points reference is configured, the same approval also signs a small
  receipt transaction (see "Give, fees and DUST points"), which pays its own network fee in SOL.
- Signed transactions go through the app's own server to Solana RPC, so the RPC URL stays private.

## Card provider
Products, prices and delivery come from Cryptorefills' public MCP server
(`api.cryptorefills.com/mcp/http`, no key) when `CRYPTOREFILLS_CATALOG=live`. Otherwise a demo list
of face values is shown and payment stays off. The USDC amount the wallet signs is the created
order's own amount (`createOrder`), labelled as such: it is not a CoinGecko figure. The order is
then tracked with its order token; the code is shown on the receipt and sent to the email given.

## Give, fees and DUST points

### Give
Besides gift cards, the app can send what your tokens are worth to a charity. The charities are a
fixed list in `lib/charities.ts`, each with the public sources that publish its wallet; the app only
ever sends to an entry on that list, never to an address typed in or passed in a link. Today there
is one: Serbs for Serbs (Srbi za Srbe), campaign "For Barič", wallet
`B2PmnxdL6n3aMBdBEKq23j8m2oSGeWSuw6q2Zp2Bj4ZL`
([their page](https://serbsforserbs.org/for-baric-serbs-for-serbs-launches-fundraising-campaign-to-help-families-affected-by-tragedy/),
[their post](https://x.com/SrbiZaSrbe/status/2131734659310489864)).

You pick an amount (1 to 50 USDC). The plan sells your tokens to USDC with Jupiter, like a gift
card, then the server builds one transaction your wallet signs: the USDC transfer to the charity, the
service fee (if any) to the fee wallet, and a Solana memo such as
`spend-the-bag give: serbs-for-serbs-baric 10.00`. Your wallet pays the network fee (a fraction of a
cent in SOL). The receipt shows the memo and a Solscan link.

### Service fee
Set on the server with `FEE_WALLET` (public address), `GIFT_FEE_BPS` and `DONATION_FEE_BPS`
(basis points, defaults 500 = 5% for gifts and 150 = 1.5% for donations, capped at 500). With no valid `FEE_WALLET`, or if the fee
wallet has no USDC account, there is no fee and the plan says so. The fee is always its own line in
the plan and the quote, before you sign. It is computed in whole USDC base units and rounds down.

- **Donations:** the fee is added on top. The charity receives exactly the amount you chose; the
  same transaction sends the fee separately.
- **Gift cards:** the payment carries only the exact order amount, so the fee goes in a second
  small transaction you sign in the same wallet approval. It is sent only after the payment
  confirmed: if the payment fails, no fee is charged.

### DUST points
Points for using Spend the Bag; no promise of value. There is no token. One point per US cent of a
gift card bought or a donation sent, counted from the USDC that moved on chain (`lib/ledger.ts`,
`pointsFor`), never from what the browser reports.

Every donation and gift card receipt carries a fixed read-only reference key (`APP_REFERENCE`, a
public key, as in Solana Pay) and a memo. The ledger is rebuilt from chain with
`getSignaturesForAddress(APP_REFERENCE)`; there is no database. A gift card receipt's memo holds a
hash of the payment's message, which ties it to the payment it records. Open `/points` with your
wallet connected to see yours.

The live `APP_REFERENCE` is `BtShrTo6je4BXqX6pFGwfqxwpMKxATM7WCrpZiNnbWSj`. It is a random
public key with no private key kept: nothing can sign for it or hold funds there. Do not change it,
or earlier receipts stop counting.

Gift card points need `GIFT_RECEIPT_KEY` on the server (a secret: `openssl rand -base64 32`). The
receipt memo (`spend-the-bag gift2: <usd> <payment hash> <order id> <sealed>`) then also carries the
Cryptorefills order id and the order token, encrypted (AES-256-GCM) and bound to your wallet, the
order and that exact payment. When points are read, the server opens it and asks Cryptorefills
(`getOrderStatus`) whether the order was paid; it scores the smaller of the USDC your wallet sent
and the order's amount, once per order. A copied memo, or a payment to anywhere else, earns
nothing. Without the key, receipts carry no order and gift cards earn no points.
`GIFT_MERCHANT_PAY_TO` / `GIFT_FACILITATOR_FEE_PAYERS` only score older x402 receipts (`gift:` memos).
The airdrop script below has no key and counts donations and those older receipts only.

If a DUST token is ever made, `scripts/dust-airdrop.ts` prepares the transfers without holding any
key. It rebuilds the ledger and writes a CSV (`wallet,points,amount`) and, with `--build`, unsigned
batched SPL transfers (base64, one per line) for the treasury owner to review and sign in their own
wallet or CLI. Dry run by default:

```bash
cd apps/spend-the-bag
SOLANA_RPC_URL=... APP_REFERENCE=<pubkey> pnpm airdrop --mint <DUST mint> --treasury <pubkey> \
  --rate <tokens per point> [--since 2026-12-01] [--build] [--out ./dust-airdrop-out]
```

The transactions use a recent blockhash, so build them right before signing.

## Use it from Claude
An MCP server (stdio) lets you do all of this by talking to Claude Code or Claude Desktop. It reads
the same server settings as the app (`COINGECKO_API_KEY`, and optionally `SOLANA_RPC_URL`,
`JUPITER_API_KEY`, `FEE_WALLET`, `APP_REFERENCE`, `CRYPTOREFILLS_CATALOG`). It never holds a key,
signs or broadcasts: it prepares, and you sign in your own wallet.

Claude Code:

```bash
claude mcp add spend-the-bag -- sh -c 'COINGECKO_API_KEY="$(security find-generic-password -s COINGECKO_API_KEY -a "$USER" -w)" pnpm --dir /path/to/long-tail/apps/spend-the-bag mcp'
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "spend-the-bag": {
      "command": "sh",
      "args": [
        "-c",
        "COINGECKO_API_KEY=\"$(security find-generic-password -s COINGECKO_API_KEY -a \"$USER\" -w)\" pnpm --dir /path/to/long-tail/apps/spend-the-bag mcp"
      ]
    }
  }
}
```

The `security` call reads the key from the macOS Keychain when the server starts, so it is never
written to a config file. On another system, set `COINGECKO_API_KEY` in the environment instead.
Use `SOLANA_RPC_URL` for plans on a busy wallet: the public endpoint rate-limits.

| Tool | What it does |
|---|---|
| `get_balance(wallet, currency?)` | Holdings in local money, each spendable, thin, dust or no market, with totals |
| `find_dust(wallet, currency?)` | The dust and thin tokens and what they return after slippage |
| `get_swap_quote(inputMint, amount, wallet?, outputMint?)` | Jupiter quote with minimum out and price impact |
| `list_services(country?, kind?)` | Gift cards, top-ups, eSIMs; says when it is the demo catalog |
| `list_charities()` | The charities that can receive, with their wallets and sources |
| `plan_purchase(wallet, productId, amount, ...)` / `plan_donation(wallet, charityId, amount, ...)` | Which tokens to sell, quotes, service fee, total |
| `prepare_purchase` / `prepare_donation` | Prepare only: a link to the app with the plan prefilled; `includeUnsigned` adds the unsigned swap (or donation) transactions |
| `get_receipt(signature)` / `get_dust_points(wallet)` | Verify a payment or donation on chain and the DUST points it earned |

Every amount carries the CoinGecko (or Jupiter, or RPC) call it came from, like the app. A
`prepare_*` link opens the app with the choice filled in and no wallet, address or recipient in
it: you connect your own wallet, review the plan again and approve there. Tests:
`apps/spend-the-bag/test/mcp.test.ts` calls every tool through an in-memory MCP client.

Example:

> **You:** I have some leftover tokens in `9Wz...WWM`. What are they worth in euros, and is any of it dust?
>
> **Claude:** (`get_balance`, `find_dust`) About 305 EUR in total, 290 EUR of it spendable. Two tokens are
> dust or thin: THIN is hard to sell (about 70% of its value after slippage) and DUST is worth under a cent.
>
> **You:** Give 10 USDC of it to the charity.
>
> **Claude:** (`list_charities`, `plan_donation`, `prepare_donation`) Serbs for Serbs, campaign "For Barič".
> Sell about 20.9 ALPHA for at least 10.15 USDC, 0.15 USDC fee on top, 10.15 USDC total. Open
> `https://spendthebag.hfsp.cloud/?intent=give&charity=serbs-for-serbs-baric&amount=10` and approve in your wallet. I have not signed or sent anything.
>
> **You:** Done. (signature) Did it go through?
>
> **Claude:** (`get_receipt`, `get_dust_points`) Confirmed: 10.00 USDC to Serbs for Serbs, 1,000 DUST points.

## Deploy (Vercel)
One Vercel project per app, all from this repository.

1. New Project → import the repository → **Root Directory** `apps/spend-the-bag`. Leave "Include
   files outside the root directory" on (the app builds `packages/core` from source).
2. `vercel.json` in this folder sets the framework, a filtered pnpm install and an ignore step that
   skips a build when nothing in this app, `packages/core` or the lockfile changed.
3. Environment variables (Production and Preview), names only here:

   | Name | Required | Notes |
   |---|---|---|
   | `COINGECKO_API_KEY` | yes | Pro key, Analyst plan or higher |
   | `SOLANA_RPC_URL` | recommended | Mainnet RPC; the public endpoint rate-limits |
   | `JUPITER_API_KEY` | optional | Higher Jupiter quote limits |
   | `SAMPLE_WALLET_ADDRESS` | optional | Public address behind "Try with a sample wallet" |
   | `CRYPTOREFILLS_CATALOG` | for the demo | `live` turns on the Cryptorefills catalog and payment |
   | `ENABLE_EXPERIMENTAL_COREPACK` | yes | `1`, so Vercel uses the pnpm version in `packageManager` |

4. Deploy. The Production URL goes in the **Live** line above and in the submission.

## Built during the hackathon
All code was written from 1 Dec 2026 onward. Nothing has been ported so far.

## Attribution
Data by [CoinGecko API](https://www.coingecko.com/en/api). On-chain data provided by
[GeckoTerminal](https://www.geckoterminal.com).
