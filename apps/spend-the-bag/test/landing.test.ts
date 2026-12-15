import { describe, expect, it } from "vitest";
import { FAQ } from "../app/landing/faqData";
import * as mcp from "../app/landing/mcp";
import config from "../next.config";

const strings = (v: unknown): string[] =>
  typeof v === "string"
    ? [v]
    : Array.isArray(v)
      ? v.flatMap(strings)
      : v && typeof v === "object"
        ? Object.values(v).flatMap(strings)
        : [];

describe("FAQ data", () => {
  it("has 13 entries with unique ids and questions", () => {
    expect(FAQ).toHaveLength(13);
    expect(new Set(FAQ.map((f) => f.id)).size).toBe(13);
    expect(new Set(FAQ.map((f) => f.q)).size).toBe(13);
    for (const f of FAQ) {
      expect(f.q.trim()).not.toBe("");
      expect(f.a.trim()).not.toBe("");
    }
  });

  it("answers use no em dash and no semicolon", () => {
    for (const f of FAQ) {
      expect(f.a, f.id).not.toContain("—");
      expect(f.a, f.id).not.toContain(";");
    }
  });
});

describe("MCP section data", () => {
  const all = strings(mcp);

  it("holds no secret-looking string", () => {
    const patterns = [/CG-[A-Za-z0-9]{10,}/, /sk-[A-Za-z0-9]{10,}/, /[1-9A-HJ-NP-Za-km-z]{43,44}/];
    for (const s of all.filter((x) => !x.includes("..."))) {
      for (const p of patterns) expect(s, `${p}`).not.toMatch(p);
    }
  });

  it("gives the Claude Code command with the placeholder path", () => {
    expect(mcp.CLAUDE_CODE_COMMAND).toContain("claude mcp add spend-the-bag");
    expect(mcp.CLAUDE_CODE_COMMAND).toContain("/path/to/long-tail");
  });
});

describe("next.config redirects", () => {
  it("sends old /app links to the landing page, not permanently", async () => {
    const rules = (await config.redirects?.()) ?? [];
    expect(rules).toHaveLength(1);
    expect(rules[0]?.source).toBe("/app");
    expect(rules[0]?.destination).toBe("/");
    expect((rules[0] as { permanent?: boolean }).permanent).toBe(false);
  });
});

describe("catalog fallback", () => {
  it("serves demo product ids from the demo even when the live catalog is on", async () => {
    const { catalogFromEnv } = await import("../lib/server/catalog-live");
    const live = { CRYPTOREFILLS_CATALOG: "live" };
    expect(catalogFromEnv(live, {}, "demo-amazon-usd").live).toBe(false);
    expect(catalogFromEnv(live, {}, "cr:US:Amazon.com:USD").live).toBe(true);
    expect(catalogFromEnv(live).live).toBe(true);
    expect(catalogFromEnv({}).live).toBe(false);
  });
  it("keeps the unavailable flag from the catalog answer", async () => {
    const { readCatalog } = await import("../lib/catalog");
    expect(readCatalog(true, { live: false, unavailable: true, products: [] })).toEqual({
      live: false,
      unavailable: true,
      products: [],
    });
  });
});
