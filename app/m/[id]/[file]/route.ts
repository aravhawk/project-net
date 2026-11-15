import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { uploads, users } from "@/lib/db/schema";
import { getMediaBase, isMediaHost } from "@/lib/media-config";
import { parseMediaFile, verifyMedia } from "@/lib/media-sign";
import { getStorage, fullKey, thumbKey } from "@/lib/storage";

export const runtime = "nodejs";

const idSchema = z.uuid();

const baseHeaders = {
  // Netlify's own CDN sits between Cloudflare and this function. It must never cache these responses: it would keep
  // answering without the database check below and beyond any Cloudflare purge. Netlify-CDN-Cache-Control applies to
  // Netlify's CDN only and is not forwarded, so Cloudflare still sees Cache-Control. Setting it on every response
  // (including 404s and 503s) also tells the Next.js adapter to leave our Cache-Control alone.
  "Netlify-CDN-Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": "inline",
  // An image response has no business running anything, even if a browser were tricked into rendering it as a page.
  "Content-Security-Policy": "default-src 'none'; sandbox",
  // The page that embeds these lives on a different origin (the app host).
  "Cross-Origin-Resource-Policy": "cross-origin",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

const plain = (body: string, status: number, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...baseHeaders, "Cache-Control": "no-store", ...extra } });
/** Every refusal looks the same and is never cached, so Cloudflare cannot remember a "no" for an image that is fine. */
const notFound = () => plain("Not found", 404);

/**
 * Approved images for the Cloudflare-proxied media host (MEDIA_BASE_URL), so Cloudflare's CSAM Scanning Tool, which
 * only sees images entering its cache, can scan them. Public and cookie-free: the only credential is the HMAC in the
 * URL (lib/media-sign.ts). Everything else is re-checked here on every request that reaches the origin: the host, the
 * signature and expiry, and that the upload is still approved and its owner not deleted. The response may then be
 * cached by Cloudflare until the URL expires (the cache lifetime never outlives the URL).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string; file: string }> }) {
  const base = getMediaBase();
  if (!base || !isMediaHost(req.headers.get("host"), base)) return notFound();

  const { id, file } = await ctx.params;
  const parsedId = idSchema.safeParse(id);
  const variant = parseMediaFile(file);
  const expiryRaw = req.nextUrl.searchParams.get("e") ?? "";
  const signature = req.nextUrl.searchParams.get("s") ?? "";
  if (!parsedId.success || !variant || !/^\d{1,12}$/.test(expiryRaw) || !signature) return notFound();

  const now = Date.now();
  const expiry = Number(expiryRaw);
  if (!verifyMedia(parsedId.data, variant, expiry, signature, now)) return notFound();

  const db = await getDb();
  const [row] = await db
    .select({ status: uploads.status, ownerStatus: users.status })
    .from(uploads)
    .innerJoin(users, eq(users.id, uploads.ownerId))
    .where(eq(uploads.id, parsedId.data))
    .limit(1);
  if (!row || row.status !== "approved" || row.ownerStatus === "deleted") return notFound();

  // Seconds until the URL stops being valid. Cloudflare and browsers may keep the image exactly that long.
  const ttl = Math.max(1, expiry - Math.floor(now / 1000));
  const cache = `public, max-age=${ttl}, s-maxage=${ttl}, immutable`;
  const etag = `"${parsedId.data}-${variant}"`;
  if (req.headers.get("if-none-match")?.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers: { ...baseHeaders, "Cache-Control": cache, ETag: etag } });
  }

  let object;
  try {
    object = await getStorage().get(variant === "thumb" ? thumbKey(parsedId.data) : fullKey(parsedId.data));
  } catch (err) {
    console.error("media read failed", err);
    // A storage hiccup, not a missing image: never let Cloudflare or a browser remember it.
    return plain("Temporarily unavailable", 503, { "Retry-After": "5" });
  }
  if (!object) return notFound();

  const body = (Buffer.isBuffer(object.body) ? new Uint8Array(object.body) : object.body) as BodyInit;
  return new Response(body, {
    headers: {
      ...baseHeaders,
      // We only ever write WebP; never echo whatever content type the store reports.
      "Content-Type": "image/webp",
      "Cache-Control": cache,
      ETag: etag,
      ...(object.size ? { "Content-Length": String(object.size) } : {}),
    },
  });
}
