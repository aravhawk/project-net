import "server-only";
import { sql } from "drizzle-orm";
import { rateLimits } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/db";
import { UserError } from "@/lib/errors";

/** Fixed-window limits per member. Keys are "<action>:<userId>". */
export const LIMITS = {
  entry: { max: 10, windowSec: 86400 },
  comment: { max: 100, windowSec: 86400 },
  follow: { max: 100, windowSec: 86400 },
  flag: { max: 20, windowSec: 86400 },
  upload: { max: 40, windowSec: 86400 },
  domainCheck: { max: 30, windowSec: 3600 },
  /** Composer previews render markdown (syntax highlighting, math) on the server: the most CPU-expensive action. */
  preview: { max: 600, windowSec: 3600 },
  edit: { max: 200, windowSec: 86400 },
  collection: { max: 50, windowSec: 86400 },
  /** Mutes, blocks, tag follows and space joins: cheap, but each changes feed queries for the member. */
  social: { max: 300, windowSec: 86400 },
  profile: { max: 60, windowSec: 86400 },
  /** Starting a builder agent run. Each one can use sandbox minutes and a share of the model pool. */
  agentRun: { max: 40, windowSec: 86400 },
  /** The live "is this address free" check on the build forms: one call per pause in typing. */
  appAddressCheck: { max: 600, windowSec: 3600 },
  /** Turning push notifications on for a browser. Each call writes a device row. */
  push: { max: 30, windowSec: 86400 },
  /**
   * Bug reports reach the people who run the network (audit log and support inbox), so they are limited three ways:
   * a short burst window per member (so ten cannot arrive at once), a daily cap per member, and one daily cap for the
   * whole network (so many accounts cannot add up to a flood). See lib/support/bug-report.ts.
   */
  bugReportBurst: { max: 3, windowSec: 3600 },
  bugReport: { max: 10, windowSec: 86400 },
  bugReportAll: { max: 200, windowSec: 86400 },
} as const;

export async function rateLimit(db: DbOrTx, action: keyof typeof LIMITS, userId: string) {
  const { max, windowSec } = LIMITS[action];
  const windowStart = new Date(Math.floor(Date.now() / 1000 / windowSec) * windowSec * 1000);
  const [row] = await db
    .insert(rateLimits)
    .values({ key: `${action}:${userId}`, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.key, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count });
  if (row.count > max) throw new UserError("You’ve reached the limit for this. Try again later.", "rate_limited");
}
