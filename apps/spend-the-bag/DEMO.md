# Spend the Bag: demo script (under 3 minutes)

For the submission video. Record at 1280×800 or larger, browser zoom 110 %, one take per scene.

## Before recording
- Deployed with `CRYPTOREFILLS_CATALOG=live`, `COINGECKO_API_KEY`, `SOLANA_RPC_URL` and
  `SAMPLE_WALLET_ADDRESS` set (see the README's Deploy section).
- A Phantom wallet on mainnet holding a few odd tokens: at least one liquid token worth more than
  the card, one thin token, some dust. Keep a little SOL (0.01 is plenty) for the network fees of
  the swap and the payment.
- A real email inbox open in another tab, to show the code arriving.
- Pick the card in advance: the cheapest card the live catalog lists for your country (about 5 USD).
- If the live purchase fails on the day, record scenes 1 to 4 against the live site, then cut to a
  pre-recorded purchase. Say so in the submission notes.

## Script
| Time | On screen | Say |
|---|---|---|
| 0:00 | Home page, wallet not connected | "Most Solana wallets end up with a dozen tokens nobody remembers buying. What are they actually worth, and can I spend them?" |
| 0:15 | Tap "Try with a sample wallet" | "No wallet needed to look. Here's a public sample wallet, read-only." |
| 0:25 | Holdings list fills in, in local money | "Every token valued in euros, sorted by what you can really spend. Some are liquid, some are too thin to sell, the rest is dust." |
| 0:45 | Tap a source link on one value | "Every number shows where it came from: the CoinGecko endpoint and the exact time." |
| 1:00 | Connect Phantom | "Now my own wallet." |
| 1:10 | Spend it panel: pick a gift card or top-up, then "See what to sell" | "I pick a card. The app picks which tokens to sell, liquid ones first, and shows a live Jupiter quote for each." |
| 1:35 | Quote panel, leftover shown | "It tells me exactly what I sell, what the card costs in USDC and in euros, and what's left over." |
| 1:50 | "Swap and pay", first wallet approval | "Two approvals. First, the swaps to USDC." |
| 2:05 | Second approval | "Then the USDC payment to Cryptorefills on Solana. The app checks and creates the order through Cryptorefills' MCP server, and the wallet sends the exact amount to the order's address, paying a fraction of a cent in SOL." |
| 2:25 | "Your card is ready", code and Explorer links | "Card delivered. Every transaction is on Solana Explorer, and the app never touched my keys." |
| 2:45 | Footer attribution | "Spend the Bag. Leftover tokens, real things. Data by CoinGecko." |

## Shots to keep as screenshots for the README
1. Holdings list in local money with the four labels.
2. Source panel open on one value.
3. Sell plan with Jupiter quotes.
4. Receipt with Explorer links.
