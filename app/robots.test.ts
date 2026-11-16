import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let host = "theprojectnet.com";
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host }) }));

describe("app/robots.ts", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://theprojectnet.com");
    vi.stubEnv("MEDIA_BASE_URL", "https://media.joinpn.com");
  });
  afterEach(() => vi.unstubAllEnvs());

  const run = async (context: string, requestHost: string) => {
    vi.stubEnv("PN_DEPLOY_CONTEXT", context);
    host = requestHost;
    return (await import("./robots")).default();
  };

  it("production on the app host allows crawling and names the sitemap", async () => {
    const robots = await run("production", "theprojectnet.com");
    expect(robots.sitemap).toBe("https://theprojectnet.com/sitemap.xml");
    expect(robots.rules).toEqual([expect.objectContaining({ userAgent: "*", allow: "/" })]);
  });

  it("production on the media host disallows everything", async () => {
    expect(await run("production", "media.joinpn.com")).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
  });

  it("a deploy preview disallows everything", async () => {
    expect(await run("deploy-preview", "theprojectnet.com")).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
  });
});
