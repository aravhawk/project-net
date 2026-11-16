import { readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCustomRoute } from "next/dist/lib/build-custom-route";
import type { Header } from "next/dist/lib/load-custom-routes";
import {
  buildRobots,
  CRAWLABLE_NOINDEX,
  isIndexable,
  NOINDEX,
  PUBLIC_PAGES,
  ROBOTS_DISALLOW,
  robotsHeaderRules,
} from "./indexing";

const CONTEXTS = ["production", "deploy-preview", "branch-deploy", "dev", ""];
const PREVIEWS = CONTEXTS.filter((c) => c !== "production");

/** Paths that must never be indexable, whatever the deploy: the signed-in app, auth and join screens, API, media, assets. */
const PRIVATE_PATHS = [
  "/home",
  "/e/abc",
  "/u/someone",
  "/s/software",
  "/spaces",
  "/saved",
  "/saved/all",
  "/search",
  "/tags/robotics",
  "/new",
  "/notifications",
  "/invites",
  "/settings/account",
  "/report-bug",
  "/mod/images",
  "/admin/tree",
  "/join/PN-TK6J-1B6F",
  "/sign-in",
  "/sign-in/factor-one",
  "/sign-up",
  "/sign-up/google",
  "/onboarding",
  "/welcome",
  "/suspended",
  "/account/deleted",
  "/api/uploads",
  "/media/abc",
  "/m/abc/full.webp",
  "/icons/icon-512.png",
  "/icon",
  "/opengraph-image",
  "/robots.txt",
  "/sitemap.xml",
  "/terms/extra",
  "/termsx",
  "/privacy.json",
  "/conductor",
];

type Rule = Header;

/**
 * The X-Robots-Tag a path gets from a list of next.config header rules, matched the way Next compiles them (same
 * path-to-regexp options), with a later rule overriding an earlier one for the same key. Null when there is none.
 */
function robotsHeader(rules: Rule[], pathname: string, requestHeaders: Record<string, string> = {}): string | null {
  let value: string | null = null;
  for (const rule of rules) {
    const { regex } = buildCustomRoute("header", rule);
    if (!new RegExp(regex).test(pathname)) continue;
    if (rule.has?.some((h) => h.type !== "header" || !(h.key in requestHeaders))) continue;
    for (const h of rule.headers) if (h.key.toLowerCase() === "x-robots-tag") value = h.value;
  }
  return value;
}

describe("X-Robots-Tag rules", () => {
  it("outside production every path, public pages included, is noindex", () => {
    for (const context of PREVIEWS) {
      const rules = robotsHeaderRules(context);
      for (const p of [...PUBLIC_PAGES, ...PRIVATE_PATHS]) expect(robotsHeader(rules, p), `${context} ${p}`).toBe(NOINDEX);
    }
  });

  it("in production only the public pages go without it", () => {
    const rules = robotsHeaderRules("production");
    for (const p of PUBLIC_PAGES) expect(robotsHeader(rules, p), p).toBeNull();
    for (const p of PRIVATE_PATHS) expect(robotsHeader(rules, p), p).toBe(NOINDEX);
  });

  it("RSC payloads of the public pages stay noindex in production", () => {
    const rules = robotsHeaderRules("production");
    for (const p of PUBLIC_PAGES) expect(robotsHeader(rules, p, { rsc: "1" }), p).toBe(NOINDEX);
  });

  it("the header and the meta tag never disagree", () => {
    for (const context of CONTEXTS) {
      const rules = robotsHeaderRules(context);
      for (const p of [...PUBLIC_PAGES, ...PRIVATE_PATHS]) {
        expect(robotsHeader(rules, p) === null, `${context} ${p}`).toBe(isIndexable(p, context));
      }
    }
  });
});

describe("next.config.ts headers", () => {
  afterEach(() => vi.unstubAllEnvs());

  const load = async (context: string) => {
    vi.resetModules();
    vi.stubEnv("CONTEXT", context);
    const config = (await import("../../next.config")).default;
    return (await config.headers!()) as Rule[];
  };

  it("uses the build's CONTEXT, and no other rule sets X-Robots-Tag", async () => {
    for (const context of CONTEXTS) {
      const rules = await load(context);
      const setters = rules.filter((r) => r.headers.some((h) => h.key.toLowerCase() === "x-robots-tag"));
      expect(setters, context).toEqual(robotsHeaderRules(context));
      for (const p of [...PUBLIC_PAGES, ...PRIVATE_PATHS]) {
        expect(robotsHeader(rules, p) === null, `${context} ${p}`).toBe(isIndexable(p, context));
      }
    }
  });
});

describe("robots.txt", () => {
  const appUrl = "https://theprojectnet.com";

  it("disallows everything outside production, with no sitemap", () => {
    for (const context of PREVIEWS) {
      expect(buildRobots({ context, appUrl, mediaHost: false })).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
    }
  });

  it("disallows everything on the media host, production included", () => {
    for (const context of CONTEXTS) {
      expect(buildRobots({ context, appUrl, mediaHost: true })).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
    }
  });

  it("in production allows the public pages, keeps out the private areas and names the sitemap", () => {
    const robots = buildRobots({ context: "production", appUrl, mediaHost: false });
    expect(robots.sitemap).toBe("https://theprojectnet.com/sitemap.xml");
    const [rule] = robots.rules;
    expect(rule.userAgent).toBe("*");
    const blocked = (p: string) => ROBOTS_DISALLOW.some((d) => p.startsWith(d));
    // Pages, and what a crawler needs to render them and show the card and favicon.
    for (const p of [...PUBLIC_PAGES, "/_next/static/chunks/app.js", "/opengraph-image", "/icon", "/favicon.ico", "/icons/icon-512.png"]) {
      expect(blocked(p), p).toBe(false);
    }
    for (const p of ["/home", "/e/abc", "/u/someone", "/s/x", "/settings", "/mod", "/admin", "/api/uploads", "/media/x", "/m/x/full.webp", "/account/deleted", "/onboarding"]) {
      expect(blocked(p), p).toBe(true);
    }
    // Linked from public pages or shared outside the site: crawlable so the noindex header is seen.
    for (const p of ["/sign-in", "/sign-up", "/join/PN-TK6J-1B6F"]) expect(blocked(p), p).toBe(false);
  });
});

describe("every route is classified", () => {
  const app = path.resolve(__dirname, "../../app");
  const dirs = (dir: string) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  // Directories that are not pages a crawler can land on.
  const NOT_PAGES = new Set(["actions", "icons"]);

  it("each top-level path is public, disallowed in robots.txt, or crawlable noindex on purpose", () => {
    const segments = [...dirs(app).filter((d) => d !== "(app)"), ...dirs(path.join(app, "(app)"))];
    expect(segments.length).toBeGreaterThan(10);
    for (const segment of segments) {
      if (NOT_PAGES.has(segment)) continue;
      const p = `/${segment}`;
      const covered =
        PUBLIC_PAGES.includes(p as never) ||
        ROBOTS_DISALLOW.some((d) => p === d || `${p}/`.startsWith(d)) ||
        CRAWLABLE_NOINDEX.some((d) => p === d || `${p}/`.startsWith(d));
      expect(covered, `${p}: add it to PUBLIC_PAGES, ROBOTS_DISALLOW or CRAWLABLE_NOINDEX in lib/seo/indexing.ts`).toBe(true);
    }
  });
});
