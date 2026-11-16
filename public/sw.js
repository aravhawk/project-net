/*
 * The Project Network service worker. Hand written, no dependencies. See docs/architecture.md ("PWA").
 *
 * It does exactly four things:
 *   1. Precaches the offline page and answers failed page navigations with it.
 *   2. Keeps public, content-hashed build assets (/_next/static/*) and our icons so the app opens faster.
 *   3. Waits for the member's go-ahead before taking over from an older version (see the SKIP_WAITING message).
 *   4. Shows push notifications for members who turned them on, and opens their link when tapped (lib/push).
 *
 * It never stores pages, RSC payloads, API or server action responses, uploads or anything with cookies. Which
 * requests it may touch is decided in sw-policy.js, which is unit tested; every other request is left to the browser.
 */
"use strict";

importScripts("/sw-policy.js");

var policy = self.PnSwPolicy;

/**
 * Hash of the files in PRECACHE_URLS (first 12 hex characters of the SHA-256 of their bytes, in list order). It names
 * the precache, so changing the offline page makes this file change, which makes browsers install a fresh worker.
 * lib/pwa/sw.test.ts fails with the new value when the files change without it.
 */
var PRECACHE_REVISION = "a7c57209783a";

var PRECACHE = policy.PRECACHE_PREFIX + PRECACHE_REVISION;
var STATIC = policy.STATIC_CACHE;

self.addEventListener("install", function (event) {
  event.waitUntil(
    (async function () {
      var cache = await caches.open(PRECACHE);
      // "reload" skips the HTTP cache so a new worker never precaches a stale copy.
      await cache.addAll(
        policy.PRECACHE_URLS.map(function (url) {
          return new Request(url, { cache: "reload" });
        }),
      );
      // The very first install has nothing to replace, so it can take over at once. Later versions wait for the page
      // to ask (the "Refresh" toast), so a running session is never switched under the member.
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    (async function () {
      var names = await caches.keys();
      await Promise.all(
        policy.cachesToDelete(names, [PRECACHE, STATIC]).map(function (name) {
          return caches.delete(name);
        }),
      );
      // Navigation preload stays OFF. With it on, the browser sends every page request early, and when this worker then
      // leaves a request to the browser (the /api/ pages, by design) it sends it a second time. A sign-in callback that
      // arrives twice spends its one-time code on the first request and fails the second, so a member saw "connected"
      // and an error together. The setting is stored on the registration, so older installs have it on until this runs.
      if (self.registration.navigationPreload) await self.registration.navigationPreload.disable();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
  // Settings asks before turning push on: a worker from before push was added never answers, so the page knows to
  // update first (lib/push/client.ts).
  else if (event.data && event.data.type === "CAPABILITIES" && event.ports && event.ports[0]) event.ports[0].postMessage({ push: true });
});

self.addEventListener("fetch", function (event) {
  var decision = policy.classifyRequest(event.request, self.location.origin);
  // Anything not handled below is not intercepted: no respondWith, the browser does what it always did.
  if (decision.kind === "navigation") event.respondWith(navigate(event));
  else if (decision.kind === "immutable") event.respondWith(cacheFirst(event));
  else if (decision.kind === "revalidate") event.respondWith(staleWhileRevalidate(event));
  else if (decision.kind === "precached") event.respondWith(precached(event.request));
});

self.addEventListener("push", function (event) {
  var data = null;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  var shown = policy.pushNotification(data, self.location.origin);
  // Browsers require every push to show a notification; a silent push can cost the site its permission.
  event.waitUntil(self.registration.showNotification(shown.title, shown.options));
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var target = policy.notificationTarget(event.notification.data, self.location.origin);
  event.waitUntil(
    (async function () {
      var windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Reuse an open window of the app when there is one, so a tap does not stack up tabs.
      for (var i = 0; i < windows.length; i++) {
        var client = windows[i];
        if (new URL(client.url).origin !== self.location.origin || !("focus" in client)) continue;
        await client.focus();
        if ("navigate" in client) {
          try {
            await client.navigate(target);
            return;
          } catch {
            // An uncontrolled window cannot be navigated by the worker: open a new one instead.
          }
        }
        break;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

/** Pages: always the network, never stored. Only when the request itself fails do we show the offline page. */
async function navigate(event) {
  try {
    var preloaded = await event.preloadResponse;
    return preloaded || (await fetch(event.request));
  } catch {
    var offline = await caches.match(policy.OFFLINE_URL, { cacheName: PRECACHE });
    return (
      offline ||
      new Response("You are offline.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } })
    );
  }
}

async function precached(request) {
  var hit = await caches.match(request, { cacheName: PRECACHE, ignoreSearch: true });
  return hit || fetch(request);
}

async function remember(request, response) {
  if (!policy.shouldStore(response)) return;
  var cache = await caches.open(STATIC);
  await cache.put(request, response);
  var keys = await cache.keys();
  var evict = policy.keysToEvict(
    keys.map(function (key) {
      return key.url;
    }),
    policy.STATIC_MAX_ENTRIES,
  );
  await Promise.all(
    evict.map(function (url) {
      return cache.delete(url);
    }),
  );
}

async function cacheFirst(event) {
  var hit = await caches.match(event.request, { cacheName: STATIC, ignoreVary: true });
  if (hit) return hit;
  var response = await fetch(event.request);
  event.waitUntil(remember(event.request, response.clone()));
  return response;
}

async function staleWhileRevalidate(event) {
  var hit = await caches.match(event.request, { cacheName: STATIC, ignoreVary: true });
  var refresh = fetch(event.request).then(function (response) {
    return remember(event.request, response.clone()).then(function () {
      return response;
    });
  });
  if (hit) {
    event.waitUntil(refresh.catch(function () {}));
    return hit;
  }
  return refresh;
}
