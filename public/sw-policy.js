/*
 * What the service worker may touch. Pure functions, no browser APIs, so the rules are unit tested
 * (lib/pwa/sw-policy.test.ts) and sw.js loads this same file with importScripts. Plain JavaScript on purpose: files
 * in public/ are served as they are, with no build step.
 *
 * Privacy is the rule that matters. This is a members-only site, so the worker must never keep a page, an RSC
 * payload, an API response, a server action result or an uploaded image. It stores only two things: the offline page
 * (precached) and public, content-addressed build assets plus our own icons. Everything else is "bypass": the worker
 * does not call respondWith, so the browser handles the request exactly as if no worker existed.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PnSwPolicy = api;
})(typeof self !== "undefined" ? self : this, function () {
  var CACHE_PREFIX = "pn-";
  var STATIC_CACHE = "pn-static-v1";
  var PRECACHE_PREFIX = "pn-precache-";
  var OFFLINE_URL = "/offline.html";
  /** Everything the offline page needs to render with no network. Change one of these files and the revision in sw.js must change too (a test enforces it). */
  var PRECACHE_URLS = [OFFLINE_URL, "/offline.js", "/offline/newsreader-regular.ttf", "/offline/newsreader-italic.ttf"];
  /** Entries kept in the static cache. Old deploys leave old hashed files behind, so the oldest are evicted first. */
  var STATIC_MAX_ENTRIES = 160;

  /** Build output named by content hash: a URL never changes meaning, so cache-first is safe. */
  var IMMUTABLE_PREFIX = "/_next/static/";
  /** Brand icons are public, but keep their URLs fresh: stale-while-revalidate. */
  var REVALIDATE_PREFIX = "/icons/";
  /** Navigations to these are never answered by the worker (OAuth and download flows, signed media, private files). */
  var NAVIGATION_BYPASS_PREFIXES = ["/api/", "/media/", "/m/", "/_next/"];
  /** Next.js client requests: RSC payloads, prefetches, server actions. Always personal, never cached. */
  var NEXT_HEADERS = ["rsc", "next-action", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "next-url"];

  function header(request, name) {
    var headers = request && request.headers;
    if (!headers) return null;
    return typeof headers.get === "function" ? headers.get(name) : headers[name] || null;
  }

  function startsWithAny(path, prefixes) {
    for (var i = 0; i < prefixes.length; i++) if (path.indexOf(prefixes[i]) === 0) return true;
    return false;
  }

  var bypass = function (reason) {
    return { kind: "bypass", reason: reason };
  };

  /**
   * Decide what the worker does with a request.
   *   bypass      leave it to the browser (the default for everything)
   *   navigation  network, and the offline page when the network fails. Never stored.
   *   immutable   cache first (hashed build assets)
   *   revalidate  cache, refreshed in the background (icons)
   *   precached   served from the install-time cache (the offline page's own files)
   */
  function classifyRequest(request, origin) {
    if (request.method !== "GET") return bypass("method");
    var url;
    try {
      url = new URL(request.url);
    } catch (e) {
      return bypass("url");
    }
    if (url.origin !== origin) return bypass("cross-origin"); // Clerk, Cloudflare Turnstile, the media host
    if (header(request, "authorization")) return bypass("authorization");
    if (header(request, "range")) return bypass("range");
    for (var i = 0; i < NEXT_HEADERS.length; i++) if (header(request, NEXT_HEADERS[i]) !== null) return bypass("next-client");
    if (/text\/x-component/i.test(header(request, "accept") || "")) return bypass("rsc");
    if (url.searchParams.has("_rsc")) return bypass("rsc");

    var path = url.pathname;
    if (request.mode === "navigate") {
      if (startsWithAny(path, NAVIGATION_BYPASS_PREFIXES)) return bypass("sensitive-navigation");
      if (/^(prefetch|prerender)/i.test(header(request, "sec-purpose") || header(request, "purpose") || "")) return bypass("prefetch");
      return { kind: "navigation" };
    }
    if (path.indexOf(IMMUTABLE_PREFIX) === 0) return { kind: "immutable" };
    if (path.indexOf(REVALIDATE_PREFIX) === 0) return { kind: "revalidate" };
    if (PRECACHE_URLS.indexOf(path) !== -1) return { kind: "precached" };
    return bypass("not-allowlisted");
  }

  /**
   * May this response be written to a cache? Only complete, same-origin, shareable ones. A response that says it is
   * private or must not be stored, varies on everything, or tries to set a cookie is refused even on an allowed URL.
   */
  function shouldStore(response) {
    if (!response || response.status !== 200 || response.type !== "basic") return false;
    var h = response.headers;
    var get = function (name) {
      return h && typeof h.get === "function" ? h.get(name) || "" : "";
    };
    if (/\b(no-store|private)\b/i.test(get("cache-control"))) return false;
    if (get("vary").trim() === "*") return false;
    if (get("set-cookie")) return false;
    return true;
  }

  /** Cache names this worker owns that are no longer current. Other origins' or tools' caches are never touched. */
  function cachesToDelete(names, keep) {
    return names.filter(function (name) {
      return name.indexOf(CACHE_PREFIX) === 0 && keep.indexOf(name) === -1;
    });
  }

  /** The oldest keys beyond `max` (Cache.keys() returns insertion order). */
  function keysToEvict(keys, max) {
    return keys.length > max ? keys.slice(0, keys.length - max) : [];
  }

  return {
    CACHE_PREFIX: CACHE_PREFIX,
    STATIC_CACHE: STATIC_CACHE,
    PRECACHE_PREFIX: PRECACHE_PREFIX,
    OFFLINE_URL: OFFLINE_URL,
    PRECACHE_URLS: PRECACHE_URLS,
    STATIC_MAX_ENTRIES: STATIC_MAX_ENTRIES,
    classifyRequest: classifyRequest,
    shouldStore: shouldStore,
    cachesToDelete: cachesToDelete,
    keysToEvict: keysToEvict,
  };
});
