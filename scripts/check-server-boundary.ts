// Negative build test (constitution II): a client component that imports @long-tail/core/server
// must fail `next build`. Builds a throwaway page into a throwaway dist dir, expects the
// server-only error, then removes only what it created.
//   node scripts/check-server-boundary.ts
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Check every app that exists here; apps may live in separate repos, so missing ones are skipped.
const appsDir = join(import.meta.dirname, "..", "apps");
const apps = existsSync(appsDir)
  ? readdirSync(appsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(appsDir, d.name, "app")))
      .map((d) => join(appsDir, d.name))
  : [];

function check(app: string): boolean {
  const id = randomUUID().slice(0, 12);
  const pageDir = join(app, "app", `zz-boundary-check-${id}`);
  const distDir = `.next-boundary-check-${id}`;

  // Non-recursive mkdir throws if the directory exists, so nothing of the user's is ever touched.
  mkdirSync(pageDir);
  let ok = false;
  try {
    writeFileSync(
      join(pageDir, "page.tsx"),
      `"use client";\nimport * as server from "@long-tail/core/server";\nexport default function Page() {\n  return <pre>{Object.keys(server).length}</pre>;\n}\n`,
      { flag: "wx" },
    );
    const run = spawnSync("pnpm", ["exec", "next", "build"], {
      cwd: app,
      encoding: "utf8",
      env: { ...process.env, NEXT_DIST_DIR: distDir },
    });
    const out = `${run.stdout}\n${run.stderr}`;
    ok =
      run.status !== 0 && out.includes("'server-only' cannot be imported from a Client Component");
    if (!ok) console.error(out.slice(-2000));
  } finally {
    rmSync(pageDir, { recursive: true, force: true });
    rmSync(join(app, distDir), { recursive: true, force: true });
  }
  return ok;
}

if (apps.length === 0) {
  console.log("SKIP: no apps/* directory with an app/ folder here, nothing to check.");
  process.exit(0);
}

let failed = false;
for (const app of apps) {
  if (check(app))
    console.log(
      `OK: ${app}: importing @long-tail/core/server from a client component fails the build.`,
    );
  else {
    failed = true;
    console.error(
      `FAIL: ${app}: a client component could import @long-tail/core/server without a build error.`,
    );
  }
}
if (failed) process.exit(1);
