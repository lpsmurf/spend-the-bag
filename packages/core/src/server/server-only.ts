// Fails fast if the server entry is bundled for a browser (constitution II).
if (typeof window !== "undefined") {
  throw new Error("@long-tail/core/server was imported in a browser bundle.");
}
