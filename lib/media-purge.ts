import "server-only";
import { getMediaBase } from "@/lib/media-config";
import { liveMediaExpiries, signedMediaPath, type MediaVariant } from "@/lib/media-sign";

/**
 * Best-effort Cloudflare cache purge for images that stop being servable (an approved image revoked or deleted).
 *
 * The origin already refuses to serve such an image (app/m/[id]/[file]/route.ts re-checks the database), but
 * Cloudflare keeps answering from its cache until the object expires, which is at most 12 hours after the URL was
 * issued. With CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN (permission Zone > Cache Purge > Purge) set, this asks
 * Cloudflare to drop the cached copies right away. Without them a revoked image can stay cached for up to 12 hours.
 *
 * Purge by URL needs the exact cached URLs, query string included. We can rebuild them: the signature is
 * deterministic and only the two expiry buckets that can be live right now are ever in the wild.
 *
 * Never throws: a purge problem must not fail a moderation action or an account purge. It is logged.
 */
const API = "https://api.cloudflare.com/client/v4";
const VARIANTS: MediaVariant[] = ["full", "thumb"];
/** Cloudflare accepts at most 30 URLs per purge request (free plan). */
const MAX_FILES_PER_REQUEST = 30;
const URLS_PER_UPLOAD = VARIANTS.length * 2;
const TIMEOUT_MS = 8000;

export function purgeConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(getMediaBase(env) && env.CLOUDFLARE_ZONE_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim());
}

/** Every URL for these uploads that could currently be cached. */
export function cachedUrlsFor(uploadIds: string[], nowMs = Date.now()): string[] {
  const base = getMediaBase();
  if (!base) return [];
  const urls: string[] = [];
  for (const id of uploadIds) {
    for (const expiry of liveMediaExpiries(nowMs)) {
      for (const variant of VARIANTS) urls.push(`${base.origin}${signedMediaPath(id, variant, expiry)}`);
    }
  }
  return urls;
}

/** Purge several uploads. Resolves to true when every request succeeded (or there was nothing to do). */
export async function purgeUploads(uploadIds: string[]): Promise<boolean> {
  const ids = [...new Set(uploadIds)];
  if (ids.length === 0 || !purgeConfigured()) return true;
  try {
    const zone = process.env.CLOUDFLARE_ZONE_ID!.trim();
    const token = process.env.CLOUDFLARE_API_TOKEN!.trim();
    const perRequest = Math.floor(MAX_FILES_PER_REQUEST / URLS_PER_UPLOAD);
    let ok = true;
    for (let i = 0; i < ids.length; i += perRequest) {
      const files = cachedUrlsFor(ids.slice(i, i + perRequest));
      const res = await fetch(`${API}/zones/${encodeURIComponent(zone)}/purge_cache`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        ok = false;
        console.error("media purge failed", res.status);
      }
    }
    return ok;
  } catch (err) {
    console.error("media purge failed", err instanceof Error ? err.message : err);
    return false;
  }
}

export const purgeUpload = (uploadId: string) => purgeUploads([uploadId]);
