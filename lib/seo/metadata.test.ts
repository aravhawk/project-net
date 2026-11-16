import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGAL_UPDATED } from "@/lib/legal";
import { PUBLIC_PAGES } from "./indexing";
import { buildSitemap, isoDate, publicPageMetadata, siteJsonLd, siteVerification } from "./metadata";

const appUrl = "https://theprojectnet.com";
const PREVIEWS = ["deploy-preview", "branch-deploy", "dev", ""];

describe("public page metadata", () => {
  const page = (context: string) =>
    publicPageMetadata({ path: "/terms", title: "Terms of service", description: "The agreement.", context, appUrl });

  it("is indexable on production only", () => {
    expect(page("production").robots).toEqual({ index: true, follow: true, "max-image-preview": "large" });
    for (const context of PREVIEWS) expect(page(context).robots, context).toEqual({ index: false, follow: false });
  });

  it("names the canonical URL on the app origin, and the same URL for sharing", () => {
    const meta = page("production");
    expect(meta.alternates?.canonical).toBe("https://theprojectnet.com/terms");
    expect(meta.openGraph).toMatchObject({ url: "https://theprojectnet.com/terms", title: "Terms of service", siteName: "The Project Network" });
    expect(meta.twitter).toMatchObject({ card: "summary_large_image", title: "Terms of service" });
    expect(publicPageMetadata({ path: "/", title: { absolute: "Home" }, description: "d", appUrl }).alternates?.canonical).toBe(
      "https://theprojectnet.com/",
    );
  });
});

describe("sitemap", () => {
  it("lists exactly the public pages on production, with a date for each", () => {
    const map = buildSitemap({ context: "production", appUrl });
    expect(map.map((e) => e.url)).toEqual(PUBLIC_PAGES.map((p) => new URL(p, appUrl).toString()));
    for (const entry of map) expect(entry.lastModified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const legal = isoDate(LEGAL_UPDATED);
    expect(map.find((e) => e.url.endsWith("/terms"))?.lastModified).toBe(legal);
    expect(map.find((e) => e.url.endsWith("/privacy"))?.lastModified).toBe(legal);
  });

  it("is empty everywhere else", () => {
    for (const context of PREVIEWS) expect(buildSitemap({ context, appUrl }), context).toEqual([]);
  });

  it("reads the legal date as a calendar date", () => {
    expect(isoDate("November 16, 2026")).toBe("2026-11-16");
    expect(() => isoDate("soon")).toThrow();
  });
});

describe("structured data", () => {
  it("describes the organization and the site, with no search action", () => {
    const text = siteJsonLd(appUrl);
    expect(text).not.toContain("<");
    const data = JSON.parse(text);
    expect(data["@context"]).toBe("https://schema.org");
    expect(data["@graph"].map((n: { "@type": string }) => n["@type"])).toEqual(["Organization", "WebSite"]);
    expect(data["@graph"][1]).toMatchObject({ url: "https://theprojectnet.com/", publisher: { "@id": "https://theprojectnet.com/#organization" } });
    expect(text).not.toContain("potentialAction");
  });

  it("cannot close its script element", () => {
    expect(siteJsonLd("https://example.org/</script><script>x()</script>")).not.toMatch(/<\/script/i);
  });
});

describe("site verification", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  const env = { GOOGLE_SITE_VERIFICATION: " abcDEF123_-xyz ", BING_SITE_VERIFICATION: "0123456789ABCDEF0123456789ABCDEF" };

  it("renders the tokens on production only", () => {
    expect(siteVerification(env, "production")).toEqual({
      google: "abcDEF123_-xyz",
      other: { "msvalidate.01": "0123456789ABCDEF0123456789ABCDEF" },
    });
    for (const context of PREVIEWS) expect(siteVerification(env, context), context).toBeUndefined();
  });

  it("is optional, and ignores a value that is not a token", () => {
    expect(siteVerification({}, "production")).toBeUndefined();
    expect(siteVerification({ GOOGLE_SITE_VERIFICATION: '<meta name="google-site-verification" content="x">' }, "production")).toBeUndefined();
    expect(siteVerification({ BING_SITE_VERIFICATION: "0123456789ABCDEF0123456789ABCDEF" }, "production")).toEqual({
      other: { "msvalidate.01": "0123456789ABCDEF0123456789ABCDEF" },
    });
  });

  it("defaults to the build's deploy context", async () => {
    vi.stubEnv("PN_DEPLOY_CONTEXT", "deploy-preview");
    const preview = await import("./metadata");
    expect(preview.siteVerification(env)).toBeUndefined();
    expect(preview.buildSitemap()).toEqual([]);
    vi.resetModules();
    vi.stubEnv("PN_DEPLOY_CONTEXT", "production");
    const production = await import("./metadata");
    expect(production.siteVerification(env)?.google).toBe("abcDEF123_-xyz");
    expect(production.buildSitemap()).toHaveLength(PUBLIC_PAGES.length);
  });
});
