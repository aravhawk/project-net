/**
 * Media host configuration. No secrets and no Node-only imports, so proxy.ts, the CSP builder, startup validation and
 * the signing module can all share it.
 *
 * MEDIA_BASE_URL (for example https://media.joinpn.com) is a second hostname of this same deployment, normally on a
 * separate domain from the app (https://theprojectnet.com) so session cookies never reach it, that sits behind
 * Cloudflare's proxy. Approved images are served from it under signed, expiring, cacheable URLs so Cloudflare's
 * CSAM Scanning Tool (which only looks at images entering its cache) can see them. Unset, the app behaves exactly as
 * before: every image goes through the login-gated /media/<id> route.
 */
export type MediaBase = {
  /** `https://media.example.org`, no trailing slash. */
  origin: string;
  /** Lowercase host including a non-default port, as it appears in the Host header. */
  host: string;
};

type Env = Record<string, string | undefined>;

/** Parse a MEDIA_BASE_URL value. Null when empty or not an http(s) URL. A path, query or hash is ignored. */
export function parseMediaBase(raw: string | undefined | null): MediaBase | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return { origin: u.origin, host: u.host.toLowerCase() };
  } catch {
    return null;
  }
}

/** Read at call time so tests (and a changed environment) take effect without re-importing. */
export function getMediaBase(env: Env = process.env): MediaBase | null {
  return parseMediaBase(env.MEDIA_BASE_URL);
}

/** Does this request's Host header name the media host? */
export function isMediaHost(hostHeader: string | null | undefined, base: MediaBase | null = getMediaBase()): boolean {
  if (!base || !hostHeader) return false;
  return normalizeHost(hostHeader, base.origin.startsWith("https:") ? "443" : "80") === base.host;
}

/** Lowercase, drop a trailing root dot ("media.example.org.") and the scheme's default port. Only the Host header is used, never x-forwarded-host. */
function normalizeHost(value: string, defaultPort: string): string {
  let host = value.trim().toLowerCase();
  if (host.endsWith(`:${defaultPort}`)) host = host.slice(0, -(defaultPort.length + 1));
  return host.replace(/\.(?=:\d+$|$)/, "");
}
