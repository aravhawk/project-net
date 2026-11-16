import "server-only";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { users, type User } from "@/lib/db/schema";

/**
 * Members used to be created as `pending_verification` until they verified an account. Verification is optional now
 * and members are active from registration, so a leftover pending row (registered before that change, or before
 * migration 0004 reached the database) is activated the moment it is seen. Idempotent, and it touches nothing else.
 */
export async function activateLegacyPending(db: DbOrTx, row: User): Promise<User> {
  if (row.status !== "pending_verification") return row;
  const [updated] = await db
    .update(users)
    .set({ status: "active", activatedAt: row.activatedAt ?? new Date() })
    .where(and(eq(users.id, row.id), eq(users.status, "pending_verification")))
    .returning();
  if (updated) return updated;
  const [current] = await db.select().from(users).where(eq(users.id, row.id)).limit(1);
  return current ?? row;
}
