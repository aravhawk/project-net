import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import { cronSecret } from "@/lib/env";
import { sendMail } from "@/lib/mail";
import { runDigest } from "@/lib/notifications/digest";

function authorized(req: Request) {
  if (!cronSecret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${cronSecret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** Daily (netlify/functions/cron-digest.mts). Sends one digest per member with unread, un-emailed notifications. */
export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const result = await runDigest(await getDb(), sendMail);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
