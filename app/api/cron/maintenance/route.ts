import { timingSafeEqual } from "node:crypto";
import { lt } from "drizzle-orm";
import { purgeDueAccounts, type PurgeDeps } from "@/lib/account/deletion";
import { deleteClerkUser } from "@/lib/auth/clerk-admin";
import { getDb } from "@/lib/db";
import { rateLimits } from "@/lib/db/schema";
import { clerkEnabled, cronSecret } from "@/lib/env";
import { expireInvites } from "@/lib/invites/service";
import { purgeUploads } from "@/lib/media-purge";
import { deliverPushes } from "@/lib/push/deliver";
import { storage } from "@/lib/storage";
import { retryPendingUploads } from "@/lib/uploads/service";

export const runtime = "nodejs";
export const maxDuration = 60;

const RATE_LIMIT_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;

/** Real side effects for the account purge: object storage and (with Clerk configured) the Clerk user. */
const purgeDeps: PurgeDeps = {
  deleteObject: (key) => storage.del(key),
  purgeMedia: purgeUploads,
  // Already deleted (the member removed it in Clerk, or an earlier attempt got this far) counts as done.
  deleteIdentity: (identityId) => (clerkEnabled ? deleteClerkUser(identityId) : Promise.resolve()),
};

function authorized(req: Request) {
  if (!cronSecret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${cronSecret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * Every 10 minutes (netlify/functions/cron-maintenance.mts). Retries moderation for uploads stuck in `pending` (attempts < 5),
 * flips expired invites, purges accounts whose 30 day deletion grace period is over (lib/account/deletion.ts), and
 * prunes rate-limit windows older than two days, and sends or retries push notifications the after-response sender
 * missed (lib/push/deliver.ts). Each step is isolated so one failure doesn't block the rest.
 */
export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const db = await getDb();
  const out: Record<string, unknown> = {};

  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = await fn();
    } catch (err) {
      console.error(`maintenance:${name} failed`, err);
      out[name] = { error: true };
    }
  };

  await step("uploads", () => retryPendingUploads(db));
  await step("invitesExpired", () => expireInvites(db));
  await step("accountsPurged", () => purgeDueAccounts(db, purgeDeps));
  await step("pushes", () => deliverPushes(db));
  await step("rateLimitsPruned", async () => {
    const rows = await db
      .delete(rateLimits)
      .where(lt(rateLimits.windowStart, new Date(Date.now() - RATE_LIMIT_RETENTION_MS)))
      .returning({ key: rateLimits.key });
    return rows.length;
  });

  return Response.json(out, { headers: { "Cache-Control": "no-store" } });
}
