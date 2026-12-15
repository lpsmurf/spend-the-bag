import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe("browser entry boundary (constitution II, VI)", () => {
  const browserFiles = files(SRC).filter((f) => !relative(SRC, f).startsWith("server"));

  it.each(browserFiles.map((f) => [relative(SRC, f), f]))(
    "%s reads no env and no server code",
    (_, f) => {
      const text = readFileSync(f, "utf8");
      expect(text).not.toMatch(/process\.env/);
      expect(text).not.toMatch(/from\s+["'][^"']*server[^"']*["']/);
      expect(text).not.toMatch(/COINGECKO_API_KEY/);
    },
  );
});
