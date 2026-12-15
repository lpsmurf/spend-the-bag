/**
 * What browser bundles get for `@long-tail/core/server` (package.json `browser` condition).
 * Next.js fails the build when a client component pulls in `server-only`, so importing the server
 * entry from browser code is caught at build time, not at runtime (constitution II).
 */
import "server-only";
