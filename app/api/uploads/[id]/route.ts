import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getActiveApiViewer, isSameOrigin } from "@/lib/auth/api";
import { getOwnUpload, retryOwnUpload } from "@/lib/uploads/service";

export const runtime = "nodejs";
export const maxDuration = 60;

const idSchema = z.uuid();
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function resolve(ctx: { params: Promise<{ id: string }> }) {
  const viewer = await getActiveApiViewer();
  if (!viewer) return { error: json({ error: "Sign in to continue.", code: "unauthorized" }, 401) } as const;
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) return { error: json({ error: "Not found.", code: "not_found" }, 404) } as const;
  return { viewer, id: id.data } as const;
}

/**
 * The current state of one of your own uploads: { id, status, url, purpose }. Composer and settings call this on mount
 * so a held or pending image keeps its note after a reload. Anyone else's upload, or an unknown id, is a plain 404.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const r = await resolve(ctx);
  if ("error" in r) return r.error;
  const upload = await getOwnUpload(await getDb(), r.viewer.id, r.id);
  return upload ? json(upload) : json({ error: "Not found.", code: "not_found" }, 404);
}

/** Ask for another moderation check on one of your own uploads that is still pending. Throttled by the service. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return json({ error: "Forbidden.", code: "forbidden" }, 403);
  const r = await resolve(ctx);
  if ("error" in r) return r.error;
  try {
    const upload = await retryOwnUpload(await getDb(), r.viewer.id, r.id);
    return upload ? json(upload) : json({ error: "Not found.", code: "not_found" }, 404);
  } catch (err) {
    console.error("upload retry failed", err);
    return json({ error: "We couldn't check that image. Try again later.", code: "server" }, 500);
  }
}
