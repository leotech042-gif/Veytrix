import type { NextConfig } from "next";

/**
 * The browser calls the API on the same origin under `/api`. Next forwards
 * those calls to the NestJS service, so previews and remote hosts work
 * without CORS changes. Set API_URL to move the backend.
 */
const apiOrigin = (
  process.env.API_URL ??
  process.env.API_ORIGIN ??
  "http://localhost:4000"
).replace(/\/+$/, "");

const nextConfig: NextConfig = {
  transpilePackages: ["@veytrix/shared"],
  cacheComponents: true,
  partialPrefetching: true,
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
