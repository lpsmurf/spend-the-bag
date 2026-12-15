// Records golden fixtures from CoinGecko into contracts/coingecko/. Run with Node 22.18+:
//   COINGECKO_API_KEY=... node scripts/record-fixtures.ts [name ...]
// The key is read from the environment and sent as a header; it is never written to disk.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Spec {
  endpoint: string;
  params: Record<string, string>;
}

const BASE = "https://pro-api.coingecko.com/api/v3";
const root = join(import.meta.dirname, "..");
const key = process.env.COINGECKO_API_KEY;
if (!key) {
  console.error("COINGECKO_API_KEY is not set.");
  process.exit(1);
}

const all = JSON.parse(readFileSync(join(root, "scripts", "fixtures.json"), "utf8")) as Record<
  string,
  Spec | string
>;
const wanted = process.argv.slice(2);
const names = Object.keys(all).filter(
  (n) => !n.startsWith("$") && (wanted.length === 0 || wanted.includes(n)),
);
const outDir = join(root, "contracts", "coingecko");
mkdirSync(outDir, { recursive: true });
const failed: string[] = [];

for (const name of names) {
  const spec = all[name] as Spec;
  const query = new URLSearchParams();
  const path = spec.endpoint.replace(/\{(\w+)\}/g, (_, p: string) => {
    const v = spec.params[p];
    if (v === undefined) throw new Error(`${name}: missing path parameter ${p}`);
    return v;
  });
  for (const [k, v] of Object.entries(spec.params)) {
    if (!spec.endpoint.includes(`{${k}}`)) query.set(k, v);
  }
  const url = `${BASE}${path}${query.size ? `?${query}` : ""}`;
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(url, {
      headers: { accept: "application/json", "x-cg-pro-api-key": key },
    });
    body = await res.json();
  } catch (err) {
    // Network failure or a non-JSON body: keep the existing fixture.
    console.error(`${name}: FAILED (${(err as Error).message}); existing fixture kept`);
    failed.push(name);
    continue;
  }
  if (!res.ok) {
    // 401, 429, 5xx...: never overwrite a good fixture with an error response.
    console.error(`${name}: FAILED with HTTP ${res.status}; existing fixture kept`);
    failed.push(name);
    continue;
  }
  const fixture = {
    recordedAt: new Date().toISOString(),
    endpoint: spec.endpoint,
    params: spec.params,
    status: res.status,
    body,
  };
  writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${name}: ${res.status}`);
}

if (failed.length > 0) {
  console.error(`${failed.length} fixture(s) not recorded: ${failed.join(", ")}`);
  process.exit(1);
}
