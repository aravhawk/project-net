import type { NextConfig } from "next";
import { robotsHeaderRules } from "./lib/seo/indexing";

// Netlify's deploy context (production, deploy-preview, branch-deploy, dev), only available at build time. See env below.
const deployContext = process.env.CONTEXT ?? "";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

/**
 * The offline page is a static file, so it never passes through proxy.ts and gets no per-request CSP. It has no
 * inline script and loads only its own files, so a fixed policy is enough.
 */
const offlineCsp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  env: {
    // Netlify provides the deploy context (production, deploy-preview, branch-deploy, dev) only at build time; functions
    // don't receive CONTEXT at runtime. Inlining it here is how lib/env.ts knows where it runs (see deployContext).
    PN_DEPLOY_CONTEXT: deployContext,
  },
  serverExternalPackages: ["@electric-sql/pglite", "sharp"],
  // The local development database and uploads (.data, see lib/db/core.ts and lib/storage.ts) are reached through
  // process.cwd() paths, which file tracing would otherwise copy into the server function bundle.
  // pglite (the local database, about 20 MB) is only ever loaded when DATABASE_URL is unset, which production refuses to
  // do (lib/db/core.ts). Left in the trace it ships inside the server function and makes every cold start unpack it.
  outputFileTracingExcludes: {
    "*": [".data/**", "node_modules/@electric-sql/pglite/**", "node_modules/.pnpm/@electric-sql+pglite*/**"],
  },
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
    return [
      { source: "/:path*", headers: securityHeaders },
      // X-Robots-Tag: noindex on every path, except the public marketing and legal pages on production, whose robots
      // meta tag says index (lib/seo/indexing.ts).
      // The development preview of a fake build is framed by the run page on this origin (the route answers 404 anywhere else).
      { source: "/api/agents/dev-preview/:path*", headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }] },
      ...robotsHeaderRules(deployContext),
      // The service worker script (and the policy file it imports) must always be revalidated, or an update can be
      // missed for a day. These add to the security headers above; they do not replace them.
      ...["/sw.js", "/sw-policy.js"].map((source) => ({
        source,
        headers: [
          { key: "Cache-Control", value: "no-cache, max-age=0, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      })),
      { source: "/offline.html", headers: [{ key: "Content-Security-Policy", value: offlineCsp }] },
    ];
  },
};

export default nextConfig;
