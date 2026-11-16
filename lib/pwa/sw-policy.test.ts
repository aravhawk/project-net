import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

type Decision = { kind: "bypass" | "navigation" | "immutable" | "revalidate" | "precached"; reason?: string };
type Policy = {
  PRECACHE_URLS: string[];
  STATIC_MAX_ENTRIES: number;
  classifyRequest(request: Request, origin: string): Decision;
  shouldStore(response: Response): boolean;
  cachesToDelete(names: string[], keep: string[]): string[];
  keysToEvict(keys: string[], max: number): string[];
  pushNotification(data: unknown, origin: string): { title: string; options: { body: string; tag?: string; data: { url: string } } };
  notificationTarget(data: unknown, origin: string): string;
};

// public/sw-policy.js is a plain script (the worker loads it with importScripts), so load it the CommonJS way.
const policy = createRequire(import.meta.url)("../../public/sw-policy.js") as Policy;

const ORIGIN = "https://theprojectnet.com";
// A navigation Request cannot be constructed in script (mode "navigate" is reserved for the browser), so requests are plain objects with the same shape the worker reads.
const get = (path: string, init: { method?: string; mode?: string; headers?: Record<string, string> } = {}) =>
  policy.classifyRequest(
    { method: init.method ?? "GET", url: `${ORIGIN}${path}`, mode: init.mode ?? "no-cors", headers: new Headers(init.headers) } as unknown as Request,
    ORIGIN,
  );
const kind = (path: string, init?: Parameters<typeof get>[1]) => get(path, init).kind;

describe("classifyRequest: what the worker may touch", () => {
  it("caches build assets cache-first and icons stale-while-revalidate", () => {
    expect(kind("/_next/static/chunks/0a1b2c.js")).toBe("immutable");
    expect(kind("/_next/static/css/app.css")).toBe("immutable");
    expect(kind("/_next/static/media/geist.woff2")).toBe("immutable");
    expect(kind("/icons/icon-192.png")).toBe("revalidate");
  });

  it("serves the offline page's own files from the precache", () => {
    for (const url of policy.PRECACHE_URLS.filter((u) => u !== "/offline.html")) expect(kind(url)).toBe("precached");
  });

  it("answers page navigations (network first, offline page on failure) but not for sensitive paths", () => {
    for (const path of ["/home", "/e/42", "/u/ada", "/settings/account", "/sign-in", "/offline.html", "/?a=1"]) {
      expect(get(path, { mode: "navigate" }).kind, path).toBe("navigation");
    }
    for (const path of ["/api/account/export", "/api/auth/callback", "/media/abc", "/m/abc/full.webp", "/_next/static/x.js"]) {
      expect(get(path, { mode: "navigate" }).kind, path).toBe("bypass");
    }
  });

  it("never touches anything that carries member data", () => {
    const sensitive = [
      "/media/abc123",
      "/m/abc/full.webp",
      "/api/notifications/unread",
      "/api/uploads",
      "/api/account/export",
      "/_next/image?url=%2Fmedia%2Fabc&w=640&q=75",
      "/_next/data/build/home.json",
      "/home",
      "/home?_rsc=abc",
      "/notifications",
      "/settings",
      "/manifest.webmanifest",
      "/sw.js",
      "/favicon.ico",
    ];
    for (const path of sensitive) expect(kind(path), path).toBe("bypass");
  });

  it("never touches non-GET requests, even to an allowed URL (server actions, uploads)", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
      expect(kind("/_next/static/chunks/a.js", { method }), method).toBe("bypass");
      expect(kind("/home", { method }), method).toBe("bypass");
    }
    expect(get("/home", { method: "POST", headers: { "Next-Action": "abc" } }).reason).toBe("method");
  });

  it("never touches Next.js client requests: RSC payloads, prefetches, server action headers", () => {
    for (const headers of <Record<string, string>[]>[{ RSC: "1" }, { "Next-Router-Prefetch": "1" }, { "Next-Router-State-Tree": "x" }, { "Next-Url": "/home" }, { Accept: "text/x-component" }]) {
      expect(kind("/_next/static/chunks/a.js", { headers }), JSON.stringify(headers)).toBe("bypass");
      expect(kind("/home", { headers }), JSON.stringify(headers)).toBe("bypass");
    }
  });

  it("never touches cross-origin requests (Clerk, Turnstile, the media host)", () => {
    for (const url of [
      "https://clerk.theprojectnet.com/v1/client",
      "https://challenges.cloudflare.com/turnstile/v0/api.js",
      "https://media.joinpn.com/m/abc/full.webp",
      "https://evil.example/_next/static/chunks/a.js",
    ]) {
      expect(policy.classifyRequest(new Request(url), ORIGIN).kind, url).toBe("bypass");
    }
  });

  it("never touches authorized, ranged or prefetch requests", () => {
    expect(kind("/_next/static/chunks/a.js", { headers: { Authorization: "Bearer x" } })).toBe("bypass");
    expect(kind("/_next/static/chunks/a.js", { headers: { Range: "bytes=0-10" } })).toBe("bypass");
    expect(get("/home", { mode: "navigate", headers: { "Sec-Purpose": "prefetch" } }).kind).toBe("bypass");
  });

  it("ignores requests it cannot parse", () => {
    expect(policy.classifyRequest({ method: "GET", url: "not a url", headers: new Headers() } as unknown as Request, ORIGIN).kind).toBe("bypass");
  });
});

describe("shouldStore: which responses may be written to a cache", () => {
  // A constructed Response has type "default"; fetch() gives a same-origin one the type "basic".
  const basic = (init: ResponseInit = {}, body = "x") => Object.defineProperty(new Response(body, { status: 200, ...init }), "type", { value: "basic", configurable: true });

  it("accepts a complete same-origin 200 response", () => {
    expect(policy.shouldStore(basic({ headers: { "Cache-Control": "public, max-age=31536000, immutable" } }))).toBe(true);
    expect(policy.shouldStore(basic())).toBe(true);
  });

  it("refuses private, no-store, varying and cookie-setting responses", () => {
    expect(policy.shouldStore(basic({ headers: { "Cache-Control": "private, max-age=0" } }))).toBe(false);
    expect(policy.shouldStore(basic({ headers: { "Cache-Control": "no-store" } }))).toBe(false);
    expect(policy.shouldStore(basic({ headers: { Vary: "*" } }))).toBe(false);
    const withCookie = basic();
    Object.defineProperty(withCookie, "headers", { value: new Headers({ "set-cookie": "a=b" }) });
    expect(policy.shouldStore(withCookie)).toBe(false);
  });

  it("refuses errors, redirects, partial content and opaque responses", () => {
    expect(policy.shouldStore(new Response("no", { status: 404 }))).toBe(false);
    expect(policy.shouldStore(new Response("no", { status: 500 }))).toBe(false);
    expect(policy.shouldStore(new Response("part", { status: 206 }))).toBe(false);
    expect(policy.shouldStore(Response.redirect(`${ORIGIN}/sign-in`, 307))).toBe(false);
    expect(policy.shouldStore(Response.error())).toBe(false);
    const cors = basic();
    Object.defineProperty(cors, "type", { value: "cors" });
    expect(policy.shouldStore(cors)).toBe(false);
  });
});

describe("cache housekeeping", () => {
  it("deletes only our own stale caches", () => {
    const names = ["pn-precache-old", "pn-precache-new", "pn-static-v0", "pn-static-v1", "workbox-other", "next-cache"];
    expect(policy.cachesToDelete(names, ["pn-precache-new", "pn-static-v1"])).toEqual(["pn-precache-old", "pn-static-v0"]);
  });

  it("evicts the oldest entries beyond the cap", () => {
    expect(policy.keysToEvict(["a", "b", "c", "d"], 2)).toEqual(["a", "b"]);
    expect(policy.keysToEvict(["a", "b"], 2)).toEqual([]);
    expect(policy.keysToEvict([], 2)).toEqual([]);
  });
});

describe("push notifications", () => {
  it("shows our payload, and a generic notification for anything else", () => {
    const shown = policy.pushNotification({ title: "The Project Network", body: "Ada Li started following you", url: "/u/ada", tag: "n1" }, ORIGIN);
    expect(shown.title).toBe("The Project Network");
    expect(shown.options).toMatchObject({ body: "Ada Li started following you", tag: "n1", data: { url: "/u/ada" } });
    for (const data of [null, "text", 42, {}]) {
      const fallback = policy.pushNotification(data, ORIGIN);
      expect(fallback.options.body).toBe("You have a new notification.");
      expect(fallback.options.data.url).toBe("/notifications");
      expect(fallback.options.tag).toBeUndefined();
    }
  });

  it("opens only pages on this site", () => {
    expect(policy.notificationTarget({ url: "/e/1#c-2" }, ORIGIN)).toBe(`${ORIGIN}/e/1#c-2`);
    for (const url of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "e/1", 7, undefined]) {
      expect(policy.notificationTarget({ url }, ORIGIN), String(url)).toBe(`${ORIGIN}/notifications`);
    }
    expect(policy.notificationTarget(null, ORIGIN)).toBe(`${ORIGIN}/notifications`);
  });
});
