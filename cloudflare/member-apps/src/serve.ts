import { isAppSlug } from "./slug";
import { liveKey, normalizePath, VERSION_PATTERN, type Env, type LiveManifest, type R2ObjectBodyLike } from "./types";

const TEXT_TYPES: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  xml: "application/xml",
  svg: "image/svg+xml",
};

const BINARY_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  pdf: "application/pdf",
  wasm: "application/wasm",
  glb: "model/gltf-binary",
};

const CHARSET_TYPES = new Set(["text/html", "text/css", "text/javascript", "text/plain", "text/markdown", "text/csv", "application/json", "application/xml", "application/manifest+json"]);

const extensionOf = (path: string) => /\.([A-Za-z0-9]+)$/.exec(path.slice(path.lastIndexOf("/") + 1))?.[1].toLowerCase() ?? null;

/** The content type for a path, chosen from its extension alone. */
export function contentTypeFor(path: string): string {
  const ext = extensionOf(path);
  const type = (ext && (TEXT_TYPES[ext] ?? BINARY_TYPES[ext])) || "application/octet-stream";
  return CHARSET_TYPES.has(type) ? `${type}; charset=utf-8` : type;
}

function frameAncestors(env: Env): string {
  try {
    return new URL(env.PN_APP_URL).origin;
  } catch {
    return "'none'";
  }
}

function securityHeaders(env: Env): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": `frame-ancestors ${frameAncestors(env)}`,
  };
}

export function notFound(env: Env): Response {
  return new Response("<!doctype html><meta charset=utf-8><title>Not found</title><p>This page does not exist.</p>", {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...securityHeaders(env) },
  });
}

/** The public address of an app under the configured mode. */
export function appUrl(env: Env, requestUrl: URL, slug: string): string {
  return env.APPS_MODE === "subdomain" ? `https://${slug}.${env.APPS_DOMAIN}/` : `${requestUrl.origin}/${slug}/`;
}

async function liveVersions(env: Env, slug: string): Promise<{ version: string; previous: string | null } | null> {
  const live = await env.APPS.get(liveKey(slug));
  if (!live) return null;
  try {
    const manifest = JSON.parse(await live.text()) as Partial<LiveManifest>;
    if (typeof manifest.version !== "string" || !VERSION_PATTERN.test(manifest.version)) return null;
    const previous = typeof manifest.previous === "string" && VERSION_PATTERN.test(manifest.previous) ? manifest.previous : null;
    return { version: manifest.version, previous };
  } catch {
    return null;
  }
}

/**
 * True for a file under assets/ whose name carries a content hash (`index-DiwrgTda.js`, `logo.3f9a1c7e.svg`): its bytes can never
 * change under that name, so it may be cached for a year and found in the previous version. A stable name such as
 * `assets/logo.svg` is replaced in place, so caching it as immutable would keep showing the old file, and falling back to the
 * previous version would bring back one that was removed. The hash is the last dash or dot separated part of the name, at
 * least 8 characters of letters, digits, `_` and `-`, that has a digit or mixes upper and lower case (so `background` is a word).
 */
export function isContentAddressed(path: string): boolean {
  if (!path.startsWith("assets/")) return false;
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.[A-Za-z0-9]+$/, "");
  const hash = /[-.]([A-Za-z0-9_-]{8,})$/.exec(name)?.[1];
  return Boolean(hash && (/\d/.test(hash) || (/[a-z]/.test(hash) && /[A-Z]/.test(hash))));
}

/**
 * Serves one file of an app. `rawPath` is the still encoded path inside the app. A path with no extension that has no
 * object falls back to index.html so single page apps can route on the client. A missing content-hashed file under assets/
 * (`isContentAddressed`) is looked up, by its exact path only, in the previous version, which a deploy keeps: a page cached from before the deploy, or
 * a tab that is still open, asks for content-hashed files (including chunks it never loaded) that the new version replaced.
 */
export async function serveApp(request: Request, env: Env, slug: string, rawPath: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Use GET.", { status: 405, headers: { allow: "GET, HEAD", ...securityHeaders(env) } });
  }
  if (!isAppSlug(slug)) return notFound(env);
  const path = normalizePath(rawPath);
  if (path === null) return notFound(env);
  const live = await liveVersions(env, slug);
  if (!live) return notFound(env);
  const { version } = live;

  const root = `apps/${slug}/${version}/`;
  const wantsDirectory = path === "" || rawPath.endsWith("/");
  const candidates = wantsDirectory ? [`${path ? `${path}/` : ""}index.html`] : [path, `${path}/index.html`];
  if (!extensionOf(path)) candidates.push("index.html");

  for (const candidate of candidates) {
    const head = request.method === "HEAD";
    const immutable = candidate === path && isContentAddressed(path);
    const lookup = (base: string) => (head ? env.APPS.head(base + candidate) : env.APPS.get(base + candidate));
    const object = (await lookup(root)) ?? (immutable && live.previous ? await lookup(`apps/${slug}/${live.previous}/`) : null);
    if (!object) continue;
    const headers = new Headers({
      "content-type": contentTypeFor(candidate),
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=60",
      ...securityHeaders(env),
    });
    if (head) {
      headers.set("content-length", String(object.size));
      return new Response(null, { headers });
    }
    return new Response((object as R2ObjectBodyLike).body, { headers });
  }
  return notFound(env);
}
