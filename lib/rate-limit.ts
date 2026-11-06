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
  if (row.count > max) throw new UserError("You've hit today's limit for this. Try again later.", "rate_limited");
}
