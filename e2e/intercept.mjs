/**
 * End-to-end tests only. Loaded with `node --import` into the app server, it replaces outbound
 * `fetch` so every upstream (CoinGecko, Jupiter, Solana RPC, Superteam, Cryptorefills) answers
 * from recorded mock data in the module named by E2E_MOCKS. Requests to anything else, including
 * the app itself, go through unchanged. Refuses to run on Vercel.
 */
import { pathToFileURL } from "node:url";

if (process.env.VERCEL) throw new Error("e2e/intercept.mjs must never run on Vercel.");
const mocksPath = process.env.E2E_MOCKS;
if (!mocksPath) throw new Error("E2E_MOCKS is not set.");

const { handle } = await import(pathToFileURL(mocksPath).href);
const real = globalThis.fetch.bind(globalThis);

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return real(input, init);
  const body = init?.body == null ? "" : String(init.body);
  const res = await handle({
    url,
    method: init?.method ?? "GET",
    body,
    headers: new Headers(init?.headers),
  });
  if (res) return res;
  return new Response(JSON.stringify({ error: `e2e: no mock for ${url.host}${url.pathname}` }), {
    status: 599,
    headers: { "content-type": "application/json" },
  });
};
