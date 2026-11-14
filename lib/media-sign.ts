import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getSessionSecret } from "@/lib/env";
import { getMediaBase } from "@/lib/media-config";
import { mediaUrl } from "@/lib/media";

/**
 * Signed, expiring URLs for approved images on the Cloudflare-proxied media host (see lib/media-config.ts):
 *
 *   ${MEDIA_BASE_URL}/m/<uploadId>/<variant>.webp?e=<expiryUnix>&s=<base64url HMAC>
 *
 * The signature covers `uploadId|variant|expiry`. The key is HMAC-SHA256(PN_SESSION_SECRET, "media-url-v1"), so
 * there is no extra secret to manage and rotating the session secret invalidates every outstanding URL.
 *
 * Expiry is bucketed so the URL for one image is identical for everyone for hours (Cloudflare caches by full URL,
 * query string included, and a per-request URL would never hit its cache): the expiry is the end of the NEXT six hour
 * window, so a URL is valid for 6 to 12 hours. app/m/[id]/[file]/route.ts re-checks the database on every origin
 * request, so a revoked image stops being served as soon as its cached copies are purged (lib/media-purge.ts) or expire.
 */
export type MediaVariant = "full" | "thumb";

export const MEDIA_WINDOW_SECONDS = 6 * 60 * 60;
const KEY_LABEL = "media-url-v1";

const nowSeconds = (nowMs: number) => Math.floor(nowMs / 1000);

/** Expiry (unix seconds) of a URL issued at `nowMs`: the end of the next window. Always 6 to 12 hours ahead. */
export function mediaExpiry(nowMs = Date.now()): number {
  return (Math.floor(nowSeconds(nowMs) / MEDIA_WINDOW_SECONDS) + 2) * MEDIA_WINDOW_SECONDS;
}

/** Expiries of every URL that can be live at `nowMs` (issued in the previous or the current window). Used for purging. */
export function liveMediaExpiries(nowMs = Date.now()): number[] {
  const current = Math.floor(nowSeconds(nowMs) / MEDIA_WINDOW_SECONDS);
  return [(current + 1) * MEDIA_WINDOW_SECONDS, (current + 2) * MEDIA_WINDOW_SECONDS];
}

function signingKey(): Buffer {
  return createHmac("sha256", getSessionSecret()).update(KEY_LABEL).digest();
}

export function signMedia(uploadId: string, variant: MediaVariant, expiry: number): string {
  return createHmac("sha256", signingKey()).update(`${uploadId}|${variant}|${expiry}`).digest("base64url");
}

/** Constant-time signature check plus expiry. `expiry` is unix seconds. */
export function verifyMedia(uploadId: string, variant: MediaVariant, expiry: number, signature: string, nowMs = Date.now()): boolean {
  if (!Number.isSafeInteger(expiry) || expiry <= nowSeconds(nowMs)) return false;
  const given = Buffer.from(signature, "utf8");
  const want = Buffer.from(signMedia(uploadId, variant, expiry), "utf8");
  return given.length === want.length && timingSafeEqual(given, want);
}

/** `full.webp` or `thumb.webp` to a variant. Anything else is null. */
export function parseMediaFile(file: string): MediaVariant | null {
  return file === "full.webp" ? "full" : file === "thumb.webp" ? "thumb" : null;
}

/** Path and query of the signed URL, relative to the media host. */
export function signedMediaPath(uploadId: string, variant: MediaVariant, expiry: number): string {
  return `/m/${uploadId}/${variant}.webp?e=${expiry}&s=${signMedia(uploadId, variant, expiry)}`;
}

/**
 * Full signed URL on the media host, or null when MEDIA_BASE_URL is not configured. Only ever call this for an
 * upload that is approved: a held, pending or rejected image must never get a media host URL.
 */
export function signedMediaUrl(uploadId: string, variant: MediaVariant = "full", nowMs = Date.now()): string | null {
  const base = getMediaBase();
  return base ? `${base.origin}${signedMediaPath(uploadId, variant, mediaExpiry(nowMs))}` : null;
}

/**
 * URL for an APPROVED upload: the signed media host URL when configured, otherwise the login-gated /media route.
 * Callers must have checked `status === "approved"` themselves.
 */
export function approvedMediaUrl(uploadId: string | null | undefined, variant?: "thumb"): string | null {
  if (!uploadId) return null;
  return signedMediaUrl(uploadId, variant ?? "full") ?? mediaUrl(uploadId, variant);
}
