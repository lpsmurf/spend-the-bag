# Long Tail Constitution

Three hackathon entries (spend-the-bag, payout-index, token-room) on one shared core. This file and the
specs in `specs/` are the source of truth for every agent and every PR. `AGENTS.md` holds the house
rules; where the two overlap they say the same thing.

## Core Principles

### I. Every number has a source and a time
Every figure shown to a user (price, value, fiat amount, liquidity, percentage, count) is a `Figure`
from `packages/core` that carries the call that produced it: source (CoinGecko, Jupiter, Solana RPC,
Superteam, Cryptorefills), endpoint, query parameters (never the key) and the time it was read.
- CoinGecko figures name the CoinGecko endpoint, for example `/onchain/simple/networks/solana/token_price/{addresses}`.
- Derived figures (sums, ratios, value after slippage) list every input call.
- No invented, remembered or hard-coded prices, not even in a demo. A missing price is shown as
  "no price" with the reason, never as zero.
- Data older than its freshness limit is labelled stale. Stale figures can be shown but cannot be used
  to build a transaction.

### II. Keys stay on the server
`COINGECKO_API_KEY` and every other key live in server environment variables only. They never reach a
browser, a client bundle, a log line, a call log entry, a fixture or a committed file. Only an empty
`.env.example` is committed. Browser code calls our own server routes, never `pro-api.coingecko.com`.

### III. Agents prepare, users sign
No server, CLI, MCP tool, cron job or agent holds, receives or asks for a private key or seed phrase.
Code builds **unsigned** transactions; the user's wallet signs them. Every prepared transaction shows
what it does in plain words (amounts in, amounts out, fees, recipient) before the wallet opens, and has
a max slippage and an expiry.

### IV. CoinGecko attribution, always visible
Each app shows attribution per CoinGecko's attribution guide, next to the data it credits:
"Data provided by CoinGecko" linking to `https://www.coingecko.com/en/api` for market data, and
"On-chain data provided by GeckoTerminal" linking to `https://www.geckoterminal.com` where onchain
endpoints feed the view. Logos come from the CoinGecko brand kit, unaltered. Nothing implies a
partnership or endorsement.

### V. Built during the hackathon
All code is written from 1 Dec 2026 onward. Code ported from the author's earlier repos is ported in
its own commit whose message names the source repo, and is listed in that app's README under
"Built during the hackathon".

### VI. One core, standalone apps
Shared code lives in `packages/core` only. No app imports another app. Each app must build, test and
run from its own README after it is split into its own public repo with a copy of `packages/core`.
`packages/core` has two entry points: `@long-tail/core` (browser-safe, no env or key access) and
`@long-tail/core/server` (CoinGecko client, env access). Client components import only the first.

### VII. It runs from the README
Judges score execution by running the README. Every app works from a fresh clone with only the
`.env.example` values filled in. Tests run offline against recorded fixtures in `contracts/`; live calls
are opt-in smoke scripts, never in CI.

### VIII. Scope cuts beat late work
Deadline 2026-12-15T23:59:59Z. Priority: spend-the-bag, then payout-index, then token-room. Each spec
marks its P1 story as the cut line: an entry with only its P1 story done and polished is submittable.
Two finished entries beat three half-done ones.

## Security Requirements
- Secret scan (gitleaks) in CI on every PR; a hit fails the build.
- Server routes that proxy CoinGecko are rate-limited and accept only the parameters the app needs
  (no open proxy).
- Before a transaction is shown for signing, its quote is re-fetched and checked against its limits.
- Any change to transaction building, payment or signing gets the Codex review below with that focus.
- Before each submission: a Codex audit over the whole entry repo for secrets and security, then a
  fresh-clone run from the README.

## Development Workflow
- Spec Kit flow per feature: specify, (clarify), plan, tasks, implement, in `specs/NNN-name/`.
- Every change is a branch and a PR. `main` changes only through PRs with green CI.
- CI runs biome lint, typecheck, vitest, build and gitleaks.
- Review gate: after each implementation step the branch diff is audited by Codex (AX board,
  `code-review` role, findings under 2,000 characters). Findings are fixed and re-audited until clean
  before the PR is opened.
- Commits: plain subject and body, author `lpsmurf <littleplu@gmail.com>`, no co-author or tool
  attribution lines.

## Governance
This constitution overrides other practices in this repo. Every PR description states which
principles it touches. Amendments need a PR that updates this file and bumps the version.

**Version**: 1.0.0 | **Ratified**: 2026-12-12 | **Last Amended**: 2026-12-12
