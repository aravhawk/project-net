import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { NextFetchEvent } from "next/server";

const ev = {} as NextFetchEvent;
const req = (path: string, host: string) => new NextRequest(`https://${host}${path}`, { headers: { host } });

describe("proxy and the media host", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  const run = async (path: string, host: string) => (await import("./proxy")).default(req(path, host), ev) as Promise<Response> | Response;

  it("without MEDIA_BASE_URL nothing changes: pages get the CSP, /m is not special", async () => {
    const page = await run("/home", "theprojectnet.com");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("img-src 'self'");
  });

  it("the media host reaches /m/* untouched (no CSP, no auth) and nothing else", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.joinpn.com");
    const image = await run("/m/abc/full.webp", "media.joinpn.com");
    expect(image.status).toBe(200);
    expect(image.headers.get("content-security-policy")).toBeNull();
    for (const path of ["/", "/home", "/sign-in", "/api/uploads", "/media/abc", "/e/1", "/mx"]) {
      const res = await run(path, "media.joinpn.com");
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("/m/* does not exist on the main host", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.joinpn.com");
    expect((await run("/m/abc/full", "theprojectnet.com")).status).toBe(404);
    expect((await run("/m", "theprojectnet.com")).status).toBe(404);
    expect((await run("/home", "theprojectnet.com")).status).toBe(200);
  });

  it("the CSP on the main host allows images from the media origin", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.joinpn.com");
    const page = await run("/home", "theprojectnet.com");
    expect(page.headers.get("content-security-policy")).toContain("img-src 'self' data: blob: https://media.joinpn.com");
  });
});

describe("proxy matcher and the PWA files", () => {
  // The first matcher entry is a path-to-regexp group around a plain regex; the proxy must not run (no Clerk, no CSP) for these.
  const matchesProxy = async (path: string) => {
    const { config } = await import("./proxy");
    return config.matcher.some((m) => new RegExp(`^${m}$`).test(path));
  };

  it("does not run for the service worker, the manifest, icons, screenshots or the offline page", async () => {
    for (const path of [
      "/sw.js",
      "/sw-policy.js",
      "/offline.html",
      "/offline.js",
      "/offline/newsreader-regular.ttf",
      "/manifest.webmanifest",
      "/icons/icon-192.png",
      "/icons/icon-maskable-512.png",
      "/icons/shortcut-new.png",
      "/screenshots/wide-home.png",
    ]) {
      expect(await matchesProxy(path), path).toBe(false);
    }
  });

  it("still runs for pages and APIs", async () => {
    for (const path of ["/", "/home", "/sign-in", "/e/42", "/api/uploads", "/media/abc"]) expect(await matchesProxy(path), path).toBe(true);
  });
});
