import type { NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { getViewer } from "@/lib/auth/viewer";
import { buildAccountExport, exportFilename } from "@/lib/account/export";
import { getDb } from "@/lib/db";
import { allowAttempt } from "@/lib/invites/throttle";

export const runtime = "nodejs";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;
const json = (body: unknown, status: number) => Response.json(body, { status, headers });

/**
 * "Download your data" (SPEC §9, §11). Cookie-authenticated, so a page on another site must not be able to trigger it:
 * cross-site requests are refused. Available to active and pending members, and to members in the deletion grace period
 * (they may want a copy before the account goes). Suspended and banned members get nothing.
 */
export async function GET(req: NextRequest) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return json({ error: "Forbidden." }, 403);
  const viewer = await getViewer();
  if (!viewer || (viewer.status !== "active" && viewer.status !== "pending_verification")) {
    return json({ error: "Sign in to download your data." }, 401);
  }

  const db = await getDb();
  if (!(await allowAttempt(db, "account-export", viewer.id, { max: 5, windowSec: 86_400 }))) {
    return json({ error: "You can download your data five times a day. Try again tomorrow." }, 429);
  }

  const now = new Date();
  const data = await buildAccountExport(db, viewer.id, now);
  await audit(db, viewer.id, "account.export", { type: "user", id: viewer.id });
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFilename(viewer.handle, now)}"`,
    },
  });
}
