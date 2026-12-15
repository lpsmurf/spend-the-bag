import type { NextConfig } from "next";

const config: NextConfig = {
  // @long-tail/core ships TypeScript source; Next compiles it.
  transpilePackages: ["@long-tail/core"],
  // Only scripts/check-server-boundary.ts sets this, to build into a throwaway directory.
  // The app lives on the landing page now. Links to /app keep working; Next keeps the query.
  async redirects() {
    return [{ source: "/app", destination: "/", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
};

export default config;
