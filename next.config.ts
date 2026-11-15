import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

const nextConfig: NextConfig = {
  env: {
    // Netlify provides the deploy context (production, deploy-preview, branch-deploy, dev) only at build time; functions
    // don't receive CONTEXT at runtime. Inlining it here is how lib/env.ts knows where it runs (see deployContext).
    PN_DEPLOY_CONTEXT: process.env.CONTEXT ?? "",
  },
  serverExternalPackages: ["@electric-sql/pglite", "sharp"],
  // The local development database and uploads (.data, see lib/db/core.ts and lib/storage.ts) are reached through
  // process.cwd() paths, which file tracing would otherwise copy into the server function bundle.
  outputFileTracingExcludes: { "*": [".data/**"] },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  experimental: {
    // Netlify Functions accept about 4.5 MB of binary request body (6 MB, base64-encoded); uploads cap at 4 MB.
    serverActions: { bodySizeLimit: "4.5mb" },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
