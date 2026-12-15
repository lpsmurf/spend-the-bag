// DUST airdrop preparation. Rebuilds the points ledger from chain and writes, for the treasury
// owner to review and sign in their own wallet or CLI:
//   airdrop.csv        wallet,points,amount
//   transactions.txt   one UNSIGNED base64 transaction per line (only with --build)
// It never loads, reads or asks for a keypair, and sends nothing. Dry run (CSV only) by default.
//
//   SOLANA_RPC_URL=... APP_REFERENCE=<pubkey> node scripts/dust-airdrop.ts \
//     --mint <DUST mint> --treasury <pubkey> --rate <tokens per point> [--since 2026-12-01] \
//     [--build] [--per-tx 8] [--out ./dust-airdrop-out]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { allocate, buildAirdropTxs, DEFAULT_PER_TX, toCsv } from "../lib/airdrop.ts";
import { CHARITIES } from "../lib/charities.ts";
import { merchantFromEnv, pointsByWallet, type Rpc, rebuildLedger } from "../lib/ledger.ts";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function args(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (!a.startsWith("--")) throw new Error(`Unexpected argument "${a}".`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[a.slice(2)] = true;
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const a = args(process.argv.slice(2));
const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : undefined);
const mint = str("mint");
const treasury = str("treasury");
const rate = str("rate");
const reference = str("reference") ?? process.env.APP_REFERENCE;
const rpcUrl = str("rpc") ?? process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
if (!mint || !BASE58.test(mint)) fail("--mint <DUST mint address> is required.");
if (!treasury || !BASE58.test(treasury)) fail("--treasury <treasury owner pubkey> is required.");
if (!rate) fail("--rate <tokens per point> is required.");
if (!reference || !BASE58.test(reference)) fail("Set APP_REFERENCE (or --reference <pubkey>).");
const sinceArg = str("since");
const since = sinceArg ? Math.floor(Date.parse(sinceArg) / 1000) : undefined;
if (sinceArg && !Number.isFinite(since)) fail(`Bad --since "${sinceArg}".`);
const perTx = str("per-tx") ? Number(str("per-tx")) : DEFAULT_PER_TX;
const outDir = resolve(str("out") ?? "dust-airdrop-out");
const build = a.build === true;

let id = 0;
const rpc: Rpc = async <T>(method: string, params: unknown[]) => {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${method}: HTTP ${res.status}`);
  const body = (await res.json()) as { result?: T; error?: { code: number } };
  if (body.error) throw new Error(`RPC ${method}: error ${body.error.code}`);
  return body.result as T;
};

const info = await rpc<{
  value: {
    owner: string;
    data: { parsed?: { type?: string; info?: { decimals?: number } } };
  } | null;
}>("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
const decimals = info.value?.data.parsed?.info?.decimals;
if (info.value?.data.parsed?.type !== "mint" || typeof decimals !== "number")
  fail(`${mint} is not a token mint.`);
const tokenProgram = info.value.owner;

const ledger = await rebuildLedger({
  reference,
  charities: CHARITIES,
  merchant: merchantFromEnv(process.env),
  rpc,
  ...(since !== undefined ? { since } : {}),
});
if (!ledger.complete)
  console.error("Warning: the scan hit its page cap; older activity is not included.");
const rows = allocate(pointsByWallet(ledger.entries), rate, decimals);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "airdrop.csv"), `${toCsv(rows, decimals)}\n`);
console.log(
  `${ledger.entries.length} ledger entries, ${rows.length} wallets. CSV: ${join(outDir, "airdrop.csv")}`,
);
if (!build) {
  console.log("Dry run: no transactions built. Add --build to write unsigned transactions.");
  process.exit(0);
}
const { value } = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [
  { commitment: "finalized" },
]);
const txs = buildAirdropTxs({
  mint,
  treasury,
  tokenProgram,
  decimals,
  rows,
  blockhash: value.blockhash,
  perTx,
});
writeFileSync(join(outDir, "transactions.txt"), `${txs.join("\n")}\n`);
console.log(
  `${txs.length} unsigned transaction(s): ${join(outDir, "transactions.txt")}. The blockhash expires in about a minute; sign and send them with the treasury wallet, or rebuild.`,
);
