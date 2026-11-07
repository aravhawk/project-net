import "server-only";
import { and, eq, ne, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { handleSkeleton, normalizeHandle, screenHandle, type HandleScreen } from "./screening";

/**
 * SQL twin of `handleSkeleton` in ./screening.ts (keep the two in step; handles.test.ts checks parity).
 * lower, drop underscores, fold 0/1/i/|/5/3/4/7, rn -> m, vv -> w, collapse repeated letters.
 */
export function handleSkeletonSql(column: AnyPgColumn | SQL): SQL {
  return sql`regexp_replace(replace(replace(translate(replace(lower(${column}), '_', ''), '01i|5347', 'olllseat'), 'rn', 'm'), 'vv', 'w'), '(.)\\1+', '\\1', 'g')`;
}

export const HANDLE_MESSAGES = {
  format: "Use 3 to 24 lowercase letters, numbers or underscores.",
  reserved: "That handle isn't available.",
  unavailable: "That handle isn't available.",
} as const;

/** Screening plus availability against existing members (exact and look-alike). */
export async function checkHandleAvailable(db: DbOrTx, input: string, exceptUserId?: string): Promise<HandleScreen> {
  const handle = normalizeHandle(input);
  const screened = screenHandle(handle);
  if (!screened.ok) return screened;
  const [clash] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        or(eq(users.handle, handle), sql`${handleSkeletonSql(users.handle)} = ${handleSkeleton(handle)}`),
        exceptUserId ? ne(users.id, exceptUserId) : undefined,
      ),
    )
    .limit(1);
  return clash ? { ok: false, reason: "unavailable" } : screened;
}
