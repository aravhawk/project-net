import "server-only";
import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { rateLimits } from "@/lib/db/schema";
import { getSessionSecret } from "@/lib/env";

/**
 * Brute-force protection for the public /join surface (SPEC §11). Callers are strangers, so the key is a salted
 * hash of the client address, never the raw IP. Uses the shared rate_limits table (fixed windows).
 */

export const JOIN_VIEW_LIMIT = { max: 60, windowSec: 3600 } as const;
export const JOIN_SUBMIT_LIMIT = { max: 12, windowSec: 3600 } as const;

export function clientKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || headers.get("x-real-ip") || "local";
  return createHmac("sha256", getSessionSecret()).update(`client:${ip}`).digest("base64url").slice(0, 22);
}

/** Count one attempt. Returns false once the caller is over the limit for this window. */
export async function allowAttempt(
  db: DbOrTx,
  action: string,
  key: string,
  limit: { max: number; windowSec: number },
): Promise<boolean> {
  const windowStart = new Date(Math.floor(Date.now() / 1000 / limit.windowSec) * limit.windowSec * 1000);
  const [row] = await db
    .insert(rateLimits)
    .values({ key: `${action}:${key}`, windowStart, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
    .returning({ count: rateLimits.count });
  return row.count <= limit.max;
}
