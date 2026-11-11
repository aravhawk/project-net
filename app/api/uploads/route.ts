import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getActiveApiViewer, isSameOrigin } from "@/lib/auth/api";
import { UserError } from "@/lib/errors";
import { MAX_UPLOAD_BYTES } from "@/lib/uploads/image";
import { createUpload } from "@/lib/uploads/service";

export const runtime = "nodejs";
export const maxDuration = 60;

const purposeSchema = z.enum(["avatar", "cover", "inline"]);
const STATUS: Record<string, number> = {
  invalid_image: 415,
  too_large: 413,
  rate_limited: 429,
  forbidden: 403,
  scan_unavailable: 503,
};

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** POST multipart: `file`, `purpose`. Returns { id, status, url }. Errors are JSON { error, code }. */
export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return json({ error: "Forbidden.", code: "forbidden" }, 403);
  const viewer = await getActiveApiViewer();
  if (!viewer) return json({ error: "Sign in to upload images.", code: "unauthorized" }, 401);

  // Cheap rejection before buffering the body. The multipart envelope adds a little over the file size.
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD_BYTES + 64 * 1024) {
    return json({ error: "That image is larger than 4.5 MB. Choose a smaller one.", code: "too_large" }, 413);
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ error: "That upload couldn't be read.", code: "invalid" }, 400);
  }
  const file = form.get("file");
  const purpose = purposeSchema.safeParse(form.get("purpose"));
  if (!(file instanceof File) || !purpose.success) return json({ error: "Choose an image to upload.", code: "invalid" }, 400);
  if (file.size > MAX_UPLOAD_BYTES) {
    return json({ error: "That image is larger than 4.5 MB. Choose a smaller one.", code: "too_large" }, 413);
  }

  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const result = await createUpload(await getDb(), viewer.id, { purpose: purpose.data, bytes });
    return json(result, 201);
  } catch (err) {
    if (err instanceof UserError) return json({ error: err.message, code: err.code }, STATUS[err.code] ?? 400);
    console.error("upload failed", err);
    return json({ error: "We couldn't process that image. Try again.", code: "server" }, 500);
  }
}
