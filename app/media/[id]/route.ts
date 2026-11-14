import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { uploads } from "@/lib/db/schema";
import { getActiveApiViewer } from "@/lib/auth/api";
import { getStorage, fullKey, thumbKey } from "@/lib/storage";
import { canViewUpload } from "@/lib/uploads/service";
import { signedMediaUrl } from "@/lib/media-sign";

export const runtime = "nodejs";

const idSchema = z.uuid();

const baseHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": "inline",
  // An image response has no business running anything, even if a browser were tricked into rendering it as a page.
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Robots-Tag": "noindex, nofollow",
  Vary: "Cookie",
} as const;

const plain = (body: string, status: number, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...baseHeaders, "Cache-Control": "no-store", ...extra } });
const notFound = () => plain("Not found", 404);

/**
 * Every upload byte is served from here. Blob/storage URLs are never exposed and the store itself is private.
 * Visibility: approved: any active member; pending/held: owner and staff only; rejected or missing: 404 (no existence leak).
 * The status check happens on every request, before storage is touched. Approved bytes never change, so they carry an
 * ETag and a long private cache lifetime; a revalidation answers 304 after the same checks, without reading storage.
 * Bodies are streamed straight from storage, never buffered here. When MEDIA_BASE_URL is set, approved images are not
 * streamed from here at all: after the same checks this answers 302 to the signed media host URL (app/m/[id]/[file]).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const viewer = await getActiveApiViewer();
  if (!viewer) return plain("Sign in required", 401);

  const parsed = idSchema.safeParse((await ctx.params).id);
  if (!parsed.success) return notFound();

  const db = await getDb();
  const [upload] = await db
    .select({ id: uploads.id, status: uploads.status, ownerId: uploads.ownerId })
    .from(uploads)
    .where(eq(uploads.id, parsed.data))
    .limit(1);
  if (!upload || !canViewUpload(viewer, upload)) return notFound();

  const thumb = req.nextUrl.searchParams.get("v") === "thumb";
  const approved = upload.status === "approved";
  // With a Cloudflare-proxied media host configured, approved images (including inline markdown images, which store
  // /media/<id>) are served from there so Cloudflare can scan them. Owners and staff still stream non-approved ones here.
  if (approved) {
    const signed = signedMediaUrl(upload.id, thumb ? "thumb" : "full");
    if (signed) return new Response(null, { status: 302, headers: { ...baseHeaders, "Cache-Control": "private, no-store", Location: signed } });
  }

  const etag = `"${upload.id}-${thumb ? "thumb" : "full"}"`;
  const cache = approved ? "private, max-age=31536000, immutable" : "private, no-store";

  if (approved && req.headers.get("if-none-match")?.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers: { ...baseHeaders, "Cache-Control": cache, ETag: etag } });
  }

  let object;
  try {
    object = await getStorage().get(thumb ? thumbKey(upload.id) : fullKey(upload.id));
  } catch (err) {
    console.error("media read failed", err);
    // Storage hiccup, not a missing image: say so, and never let a browser or CDN remember it.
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
      ...(approved ? { ETag: etag } : {}),
      ...(object.size ? { "Content-Length": String(object.size) } : {}),
    },
  });
}
