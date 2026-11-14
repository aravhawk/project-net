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
    const page = await run("/home", "theprojectz.net");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("img-src 'self'");
  });

  it("the media host reaches /m/* untouched (no CSP, no auth) and nothing else", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.theprojectz.net");
    const image = await run("/m/abc/full.webp", "media.theprojectz.net");
    expect(image.status).toBe(200);
    expect(image.headers.get("content-security-policy")).toBeNull();
    for (const path of ["/", "/home", "/sign-in", "/api/uploads", "/media/abc", "/e/1", "/mx"]) {
      const res = await run(path, "media.theprojectz.net");
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("/m/* does not exist on the main host", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.theprojectz.net");
    expect((await run("/m/abc/full", "theprojectz.net")).status).toBe(404);
    expect((await run("/m", "theprojectz.net")).status).toBe(404);
    expect((await run("/home", "theprojectz.net")).status).toBe(200);
  });

  it("the CSP on the main host allows images from the media origin", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.theprojectz.net");
    const page = await run("/home", "theprojectz.net");
    expect(page.headers.get("content-security-policy")).toContain("img-src 'self' data: blob: https://media.theprojectz.net");
  });
});
