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

  it("a short invitation link goes to the join page, on the main host and without a session", async () => {
    const res = await run("/PN-TK6J-1B6F", "theprojectnet.com");
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/join/PN-TK6J-1B6F");
    expect(new URL(res.headers.get("location")!).host).toBe("theprojectnet.com");
    expect(res.headers.get("content-security-policy")).toBeNull();
    // Lower case and a trailing slash still land on the upper case code.
    expect(new URL((await run("/pn-tk6j-1b6f/", "theprojectnet.com")).headers.get("location")!).pathname).toBe("/join/PN-TK6J-1B6F");
  });

  it("only a bare code is a short link: other paths are left alone", async () => {
    for (const path of ["/home", "/join/PN-TK6J-1B6F", "/PN-TK6J", "/PN-TK6J-1B6F/extra", "/sign-in"]) {
      expect((await run(path, "theprojectnet.com")).status, path).toBe(200);
    }
  });

  it("the media host never serves short links", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.joinpn.com");
    expect((await run("/PN-TK6J-1B6F", "media.joinpn.com")).status).toBe(404);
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
      "/icon",
      "/apple-icon",
      "/opengraph-image",
      "/robots.txt",
    ]) {
      expect(await matchesProxy(path), path).toBe(false);
    }
  });

  it("still runs for pages and APIs", async () => {
    for (const path of ["/", "/home", "/sign-in", "/e/42", "/api/uploads", "/media/abc", "/icons", "/iconography", "/icon/x"]) expect(await matchesProxy(path), path).toBe(true);
  });
});
