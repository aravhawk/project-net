/**
 * What search engines may index (docs/architecture.md, "Search engines"). Only the public marketing and legal pages,
 * and only on the production deploy. Everything else, member content above all, is noindex everywhere.
 *
 * Three signals carry the decision and must agree for every path:
 *  - the robots meta tag (publicPageMetadata in lib/seo/metadata.ts; the root layout defaults to noindex),
 *  - the X-Robots-Tag header (robotsHeaderRules, applied by next.config.ts),
 *  - robots.txt (buildRobots, served by app/robots.ts) and the sitemap (app/sitemap.ts).
 *
 * No imports: next.config.ts loads this file, which cannot resolve the `@/` alias or read lib/env.ts. The deploy
 * context is passed in (Netlify's CONTEXT at build time, the same value lib/env.ts exposes as deployContext).
 */

/** The only indexable pages. Each is a single path segment (or the root), readable signed out, with no member content. */
export const PUBLIC_PAGES = ["/", "/terms", "/privacy", "/conduct"] as const;
export type PublicPage = (typeof PUBLIC_PAGES)[number];

/** The header value on every response that is not an indexable public page. */
export const NOINDEX = "noindex, nofollow";

/** Indexing is allowed on the Netlify production deploy only: never on deploy previews, branch deploys or locally. */
export function indexingAllowed(context: string): boolean {
  return context === "production";
}

export function isPublicPage(pathname: string): pathname is PublicPage {
  return (PUBLIC_PAGES as readonly string[]).includes(pathname);
}

/** The one decision behind the meta tag and the header. */
export function isIndexable(pathname: string, context: string): boolean {
  return indexingAllowed(context) && isPublicPage(pathname);
}

type HeaderRule = {
  source: string;
  has?: { type: "header"; key: string }[];
  headers: { key: string; value: string }[];
};

/**
 * X-Robots-Tag rules for next.config.ts `headers()`. Outside production every path gets noindex. In production every
 * path gets it except the public pages, which get no X-Robots-Tag at all (their meta tag says index). The public pages
 * are left out by the source pattern rather than overridden by a later rule, so no platform can send them two
 * contradicting headers. RSC payloads (client navigation and prefetch requests, which carry an `rsc` header) are
 * never documents to index, so they keep noindex on every path.
 */
export function robotsHeaderRules(context: string): HeaderRule[] {
  const noindex = [{ key: "X-Robots-Tag", value: NOINDEX }];
  if (!indexingAllowed(context)) return [{ source: "/:path*", headers: noindex }];
  const named = PUBLIC_PAGES.filter((p) => p !== "/").map((p) => p.slice(1));
  return [
    // `.+` never matches the root, and the lookahead skips exactly the named public pages.
    { source: `/:path((?!(?:${named.join("|")})$).+)`, headers: noindex },
    { source: "/:path*", has: [{ type: "header", key: "rsc" }], headers: noindex },
  ];
}

/**
 * Areas robots.txt keeps crawlers out of in production: the signed-in app, the screens around registration and
 * account deletion, and the API and image routes. They are also noindex (header and meta) for crawlers that ignore
 * robots.txt. Nothing a signed-out visitor could read lives here.
 */
export const ROBOTS_DISALLOW = [
  "/api/",
  "/media/",
  "/m/",
  // app/(app): the signed-in shell
  "/home",
  "/e/",
  "/u/",
  "/s/",
  "/spaces",
  "/saved",
  "/search",
  "/tags/",
  "/new",
  "/build",
  "/notifications",
  "/invites",
  "/settings",
  "/report-bug",
  "/mod",
  "/admin",
  // signed-in screens outside the shell
  "/onboarding",
  "/welcome",
  "/suspended",
  "/account/",
] as const;

/**
 * Noindex pages robots.txt deliberately leaves crawlable. They are linked from the public pages (sign in) or shared
 * outside the site (invitation links), and a crawler that is blocked from a linked URL can still list the bare URL in
 * results, which for /join/<code> would publish an invitation code. Crawlable, the noindex header keeps them out.
 */
export const CRAWLABLE_NOINDEX = ["/sign-in", "/sign-up", "/join/"] as const;

export type RobotsFile = {
  rules: { userAgent: string; allow?: string; disallow: string | string[] }[];
  sitemap?: string;
};

/** robots.txt for a request. The media host (MEDIA_BASE_URL, the same deployment) never invites crawling. */
export function buildRobots({ context, appUrl, mediaHost }: { context: string; appUrl: string; mediaHost: boolean }): RobotsFile {
  if (mediaHost || !indexingAllowed(context)) return { rules: [{ userAgent: "*", disallow: "/" }] };
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: [...ROBOTS_DISALLOW] }],
    sitemap: new URL("/sitemap.xml", appUrl).toString(),
  };
}
