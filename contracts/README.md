# contracts/

Golden fixtures recorded from real upstream responses. Tests run offline against them
(constitution VII). Nothing here is invented: every file is a recorded response.

## Layout
`contracts/coingecko/<name>.json`, one file per recorded call:

```json
{
  "recordedAt": "2026-12-13T09:00:00.000Z",
  "endpoint": "/onchain/simple/networks/solana/token_price/{addresses}",
  "params": { "addresses": "..." },
  "status": 200,
  "body": { }
}
```

No headers are stored, so no key can leak. CI's gitleaks scan covers this folder too.

## Recording
```bash
COINGECKO_API_KEY=... pnpm record-fixtures            # everything in scripts/fixtures.json
COINGECKO_API_KEY=... pnpm record-fixtures token-price  # one entry
```

The list of calls to record lives in `scripts/fixtures.json`. Add an entry there when a core task
needs a new endpoint (specs/000-core T007), then re-record.
