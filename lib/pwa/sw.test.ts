import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

/**
 * Runs the real public/sw.js in a sandbox with an in-memory Cache Storage and a scripted network, and drives its
 * install, activate, message and fetch handlers. The privacy rules are asserted on what actually lands in the caches.
 */

const PUBLIC = join(process.cwd(), "public");
const read = (file: string) => readFileSync(join(PUBLIC, file), "utf8");
const ORIGIN = "https://theprojectnet.com";
const CACHEABLE = { "Cache-Control": "public, max-age=31536000, immutable" };

/** What fetch() resolves to for a same-origin request: a "basic" response (constructed ones are "default"). */
class BasicResponse extends Response {
  get type(): ResponseType {
    return "basic";
  }
  clone(): Response {
    return new BasicResponse(super.clone().body, { status: this.status, headers: this.headers });
  }
}
const basic = (body: string, init: ResponseInit = {}) => new BasicResponse(body, init);

type Handler = (event: Record<string, unknown>) => void;
type FetchInit = { method?: string; mode?: string; headers?: Record<string, string>; url?: string };

function memoryCache() {
  const entries = new Map<string, Response>();
  const key = (r: { url: string } | string) => (typeof r === "string" ? new URL(r, ORIGIN).href : r.url);
  return {
    entries,
    match: async (r: { url: string } | string) => entries.get(key(r))?.clone(),
    put: async (r: { url: string } | string, res: Response) => void entries.set(key(r), res),
    delete: async (r: { url: string } | string) => entries.delete(key(r)),
    keys: async () => [...entries.keys()].map((url) => ({ url })),
    addAll: async (list: Request[]) => {
      for (const r of list) entries.set(key(r), new Response(`precached ${new URL(r.url).pathname}`, { status: 200 }));
    },
  };
}

type Options = {
  /** There is already an active worker (this is an update, not the first install). */
  active?: boolean;
  online?: boolean;
  /** The scripted network response. */
  respond?: () => Response;
  preload?: () => Promise<Response | undefined>;
  /** Cache storage to start from (a previous visit). */
  stores?: Map<string, ReturnType<typeof memoryCache>>;
};

function boot({ active = false, online = true, respond, preload, stores = new Map() }: Options = {}) {
  const handlers: Record<string, Handler> = {};
  const shown: { title: string; options: unknown }[] = [];
  const opened: string[] = [];
  const windows: { url: string; focused: number; navigated: string[]; focus(): Promise<void>; navigate(url: string): Promise<void> }[] = [];
  const network: string[] = [];
  // preloadEnabled starts true: an older worker turned navigation preload on, and the setting outlives it on the registration.
  const flags = { skipWaiting: 0, claimed: 0, preloadEnabled: true };
  const open = (name: string) => {
    if (!stores.has(name)) stores.set(name, memoryCache());
    return stores.get(name)!;
  };
  const box: Record<string, unknown> = {
    URL,
    // In a worker a relative URL resolves against the worker's own URL; Node's Request needs an absolute one.
    Request: class extends Request {
      constructor(input: string | Request, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, ORIGIN).href : input, init);
      }
    },
    Response,
    Headers,
    Promise,
    console,
    importScripts: (path: string) => runInNewContext(read(path), box),
    fetch: async (request: { url: string }) => {
      network.push(request.url);
      if (!online) throw new TypeError("Failed to fetch");
      return respond ? respond() : basic("network", { status: 200, headers: CACHEABLE });
    },
    caches: {
      open: async (name: string) => open(name),
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
      match: async (request: { url: string } | string, options?: { cacheName?: string }) => {
        for (const [name, store] of stores) {
          if (options?.cacheName && name !== options.cacheName) continue;
          const hit = await store.match(request);
          if (hit) return hit;
        }
        return undefined;
      },
    },
    location: { origin: ORIGIN },
    registration: {
      showNotification: async (title: string, options: unknown) => void shown.push({ title, options }),
      active: active ? {} : null,
      navigationPreload: { enable: async () => void (flags.preloadEnabled = true), disable: async () => void (flags.preloadEnabled = false) } },
    clients: {
      claim: async () => void flags.claimed++,
      matchAll: async () => windows,
      openWindow: async (url: string) => void opened.push(url),
    },
    skipWaiting: async () => void flags.skipWaiting++,
    addEventListener: (type: string, handler: Handler) => void (handlers[type] = handler),
  };
  box.self = box;
  runInNewContext(read("sw.js"), box);

  const lifecycle = async (type: "install" | "activate") => {
    const waits: Promise<unknown>[] = [];
    handlers[type]({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  /** Dispatches a fetch event. `handled` is false when the worker left the request to the browser. */
  const fetchEvent = async (path: string, init: FetchInit = {}) => {
    const request = { method: init.method ?? "GET", url: init.url ?? `${ORIGIN}${path}`, mode: init.mode ?? "no-cors", headers: new Headers(init.headers) };
    const waits: Promise<unknown>[] = [];
    let responded: Promise<Response> | undefined;
    handlers.fetch({
      request,
      preloadResponse: preload ? preload() : Promise.resolve(undefined),
      respondWith: (p: Promise<Response>) => (responded = p),
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    const response = responded ? await responded : undefined;
    await Promise.all(waits);
    return { handled: Boolean(responded), response };
  };
  const cached = () => [...stores.entries()].flatMap(([name, store]) => [...store.entries.keys()].map((url) => `${name} ${new URL(url).pathname}`));
  /** Dispatches an event that only calls waitUntil (push, notificationclick) and waits for it. */
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = [];
    handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  const openWindowAt = (url: string) => {
    const w = {
      url,
      focused: 0,
      navigated: [] as string[],
      focus: async () => void w.focused++,
      navigate: async (to: string) => void w.navigated.push(to),
    };
    windows.push(w);
    return w;
  };
  return { handlers, stores, network, flags, lifecycle, fetchEvent, cached, dispatch, shown, opened, openWindowAt };
}

const precacheRevision = () => /PRECACHE_REVISION = "([0-9a-f]+)"/.exec(read("sw.js"))?.[1];

describe("public/sw.js", () => {
  it("keeps its precache revision in step with the offline files (bump PRECACHE_REVISION when this fails)", () => {
    const policy = { self: {} as { PnSwPolicy?: { PRECACHE_URLS: string[] } } };
    runInNewContext(read("sw-policy.js"), policy.self);
    const hash = createHash("sha256");
    for (const url of policy.self.PnSwPolicy!.PRECACHE_URLS) hash.update(readFileSync(join(PUBLIC, url)));
    const expected = hash.digest("hex").slice(0, 12);
    expect(precacheRevision(), `set PRECACHE_REVISION to "${expected}" in public/sw.js`).toBe(expected);
  });

  it("precaches the offline page on install and takes over immediately only on the first install", async () => {
    const first = boot();
    await first.lifecycle("install");
    expect(first.cached().map((c) => c.split(" ")[1])).toEqual(["/offline.html", "/offline.js", "/offline/newsreader-regular.ttf", "/offline/newsreader-italic.ttf"]);
    expect(first.flags.skipWaiting).toBe(1);

    const update = boot({ active: true });
    await update.lifecycle("install");
    expect(update.flags.skipWaiting).toBe(0); // waits for the member's "Refresh"
    update.handlers.message({ data: { type: "SOMETHING_ELSE" } });
    update.handlers.message({ data: null });
    expect(update.flags.skipWaiting).toBe(0);
    update.handlers.message({ data: { type: "SKIP_WAITING" } });
    expect(update.flags.skipWaiting).toBe(1);

    // Settings asks whether this worker shows push notifications.
    const replies: unknown[] = [];
    update.handlers.message({ data: { type: "CAPABILITIES" }, ports: [{ postMessage: (m: unknown) => replies.push(m) }] });
    update.handlers.message({ data: { type: "CAPABILITIES" } }); // no port: nothing to answer
    expect(replies).toEqual([{ push: true }]);
  });

  it("on activate removes old pn- caches, keeps the current ones and anyone else's, claims clients, turns navigation preload off", async () => {
    const sw = boot();
    await sw.lifecycle("install");
    for (const name of ["pn-precache-000000000000", "pn-static-v0", "unrelated", "pn-static-v1"]) sw.stores.set(name, memoryCache());
    await sw.lifecycle("activate");
    expect([...sw.stores.keys()].sort()).toEqual([`pn-precache-${precacheRevision()}`, "pn-static-v1", "unrelated"].sort());
    expect(sw.flags.claimed).toBe(1);
    // On: the browser would send a second request for every page the worker leaves alone, such as a one-time sign-in callback.
    expect(sw.flags.preloadEnabled).toBe(false);
  });

  it("shows the offline page when a navigation fails, and the page itself when the network works", async () => {
    const down = boot({ online: false });
    await down.lifecycle("install");
    const off = await down.fetchEvent("/home", { mode: "navigate" });
    expect(off.handled).toBe(true);
    expect(await off.response!.text()).toBe("precached /offline.html");

    const up = boot();
    await up.lifecycle("install");
    const page = await up.fetchEvent("/home", { mode: "navigate" });
    expect(await page.response!.text()).toBe("network");
    expect(up.cached().some((c) => c.endsWith("/home"))).toBe(false); // pages are never stored
  });

  it("uses a navigation preload response when there is one, and falls back to the offline page if it fails", async () => {
    const sw = boot({ preload: async () => new Response("preloaded") });
    const page = await sw.fetchEvent("/home", { mode: "navigate" });
    expect(await page.response!.text()).toBe("preloaded");
    expect(sw.network).toEqual([]);

    const failing = boot({ preload: async () => Promise.reject(new TypeError("network")) });
    await failing.lifecycle("install");
    expect(await (await failing.fetchEvent("/home", { mode: "navigate" })).response!.text()).toBe("precached /offline.html");
  });

  it("answers with plain text when even the precache is gone", async () => {
    const sw = boot({ online: false });
    const res = await sw.fetchEvent("/home", { mode: "navigate" });
    expect(res.response!.status).toBe(503);
  });

  it("caches build assets cache-first and icons stale-while-revalidate", async () => {
    const sw = boot();
    await sw.fetchEvent("/_next/static/chunks/abc.js");
    expect(sw.cached()).toEqual(["pn-static-v1 /_next/static/chunks/abc.js"]);
    sw.network.length = 0;
    expect(await (await sw.fetchEvent("/_next/static/chunks/abc.js")).response!.text()).toBe("network");
    expect(sw.network).toEqual([]); // from the cache

    await sw.fetchEvent("/icons/icon-192.png");
    expect(sw.cached()).toContain("pn-static-v1 /icons/icon-192.png");
    sw.network.length = 0;
    await sw.fetchEvent("/icons/icon-192.png");
    expect(sw.network).toEqual([`${ORIGIN}/icons/icon-192.png`]); // refreshed in the background
  });

  it("works offline for assets it has stored, and fails like a normal network error for the rest", async () => {
    const stores = new Map<string, ReturnType<typeof memoryCache>>();
    await boot({ stores }).fetchEvent("/_next/static/chunks/abc.js");
    const offline = boot({ online: false, stores });
    expect(await (await offline.fetchEvent("/_next/static/chunks/abc.js")).response!.text()).toBe("network");
    await expect(offline.fetchEvent("/_next/static/chunks/other.js")).rejects.toThrow(TypeError);
  });

  it("keeps the static cache under its cap, dropping the oldest entries", async () => {
    const sw = boot();
    for (let i = 0; i < 165; i++) await sw.fetchEvent(`/_next/static/chunks/c${i}.js`);
    const kept = sw.cached();
    expect(kept).toHaveLength(160);
    expect(kept[0]).toContain("/c5.js");
    expect(kept.at(-1)).toContain("/c164.js");
  });

  it("does not intercept anything that carries member data, and never writes it to a cache", async () => {
    const sw = boot();
    await sw.lifecycle("install");
    const before = sw.cached();
    const requests: Array<[string, FetchInit | undefined]> = [
      ["/home", undefined],
      ["/home?_rsc=1abc", { headers: { RSC: "1" } }],
      ["/e/42", { headers: { Accept: "text/x-component" } }],
      ["/home", { method: "POST", headers: { "Next-Action": "abc123" } }],
      ["/api/uploads", { method: "POST" }],
      ["/api/notifications/unread", undefined],
      ["/api/account/export", { mode: "navigate" }],
      ["/api/verify/github/callback?code=abc&state=def", { mode: "navigate" }],
      ["/api/verify/orcid/callback?code=abc&state=def", { mode: "navigate" }],
      ["/media/abc123", undefined],
      ["/m/abc/full.webp", undefined],
      ["/_next/image?url=%2Fmedia%2Fabc&w=640&q=75", undefined],
      ["/sign-in", { method: "POST" }],
      ["", { url: "https://clerk.theprojectnet.com/v1/client" }],
      ["", { url: "https://challenges.cloudflare.com/turnstile/v0/api.js" }],
    ];
    for (const [path, init] of requests) {
      const result = await sw.fetchEvent(path, init);
      expect(result.handled, `${init?.method ?? "GET"} ${path || init?.url}`).toBe(false);
    }
    expect(sw.network).toEqual([]);
    expect(sw.cached()).toEqual(before);
  });

  it("never stores a response that says it is private, even from an allowed URL (it is still delivered)", async () => {
    for (const headers of <Record<string, string>[]>[{ "Cache-Control": "private" }, { "Cache-Control": "no-store" }, { Vary: "*" }]) {
      const sw = boot({ respond: () => basic("body", { status: 200, headers }) });
      const res = await sw.fetchEvent("/_next/static/chunks/p.js");
      expect(await res.response!.text()).toBe("body");
      expect(sw.cached(), JSON.stringify(headers)).toEqual([]);
    }
    const missing = boot({ respond: () => basic("nope", { status: 404 }) });
    await missing.fetchEvent("/_next/static/chunks/gone.js");
    expect(missing.cached()).toEqual([]);
  });

  it("shows a push notification and opens its link, reusing an open window", async () => {
    const sw = boot();
    const payload = { title: "The Project Network", body: "Ada Li started following you", url: "/u/ada", tag: "n1" };
    await sw.dispatch("push", { data: { json: () => payload } });
    await sw.dispatch("push", { data: { json: () => JSON.parse("not json") } });
    expect(sw.shown.map((n) => n.title)).toEqual(["The Project Network", "The Project Network"]);
    expect(sw.shown[0].options).toMatchObject({ body: payload.body, tag: "n1", data: { url: "/u/ada" } });
    expect(sw.shown[1].options).toMatchObject({ body: "You have a new notification." });

    let closed = 0;
    const click = (data: unknown) => sw.dispatch("notificationclick", { notification: { data, close: () => void closed++ } });
    await click({ url: "/u/ada" });
    expect(sw.opened).toEqual([`${ORIGIN}/u/ada`]);

    const open = sw.openWindowAt(`${ORIGIN}/home`);
    await click({ url: "https://evil.example/" });
    expect(open.focused).toBe(1);
    expect(open.navigated).toEqual([`${ORIGIN}/notifications`]);
    expect(sw.opened).toHaveLength(1);
    expect(closed).toBe(2);
  });
});
