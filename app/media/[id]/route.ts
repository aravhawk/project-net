import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { uploads } from "@/lib/db/schema";
import { getActiveApiViewer } from "@/lib/auth/api";
import { getStorage, fullKey, thumbKey } from "@/lib/storage";
import { canViewUpload } from "@/lib/uploads/service";

export const runtime = "nodejs";

const idSchema = z.uuid();

const baseHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": "inline",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Robots-Tag": "noindex, nofollow",
  Vary: "Cookie",
} as const;

const notFound = () => new Response("Not found", { status: 404, headers: { ...baseHeaders, "Cache-Control": "no-store" } });

/**
 * Every upload byte is served from here. Blob/storage URLs are never exposed. Visibility:
 * approved: any active member; pending/held: owner and staff only; rejected or missing: 404 (no existence leak).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const viewer = await getActiveApiViewer();
  if (!viewer) return new Response("Sign in required", { status: 401, headers: { ...baseHeaders, "Cache-Control": "no-store" } });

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
  const object = await getStorage()
    .get(thumb ? thumbKey(upload.id) : fullKey(upload.id))
    .catch((err) => {
      console.error("media read failed", err);
      return null;
    });
  if (!object) return notFound();

  const body = (Buffer.isBuffer(object.body) ? new Uint8Array(object.body) : object.body) as BodyInit;
  return new Response(body, {
    headers: {
      ...baseHeaders,
      // We only ever write WebP; never echo whatever content type the store reports.
      "Content-Type": "image/webp",
      "Cache-Control":
        upload.status === "approved" ? "private, max-age=31536000, immutable" : "private, no-store",
    },
  });
}
