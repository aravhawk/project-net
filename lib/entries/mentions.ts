import "server-only";
import { and, eq, inArray, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { blocks, users } from "@/lib/db/schema";

/**
 * Resolve @handles to active members who may be notified by `actorId`
 * (excludes the actor and anyone in a block relationship with them).
 */
export async function resolveMentionTargets(db: DbOrTx, handles: string[], actorId: string): Promise<string[]> {
  if (handles.length === 0) return [];
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.handle, handles), eq(users.status, "active")));
  const ids = rows.map((r) => r.id).filter((id) => id !== actorId);
  if (ids.length === 0) return [];
  const blocked = await db
    .select({ a: blocks.userId, b: blocks.blockedId })
    .from(blocks)
    .where(
      or(
        and(eq(blocks.blockedId, actorId), inArray(blocks.userId, ids)),
        and(eq(blocks.userId, actorId), inArray(blocks.blockedId, ids)),
      ),
    );
  const out = new Set(blocked.flatMap((b) => [b.a, b.b]));
  return ids.filter((id) => !out.has(id));
}

/** True when either member has blocked the other. */
export async function isBlockedEitherWay(db: DbOrTx, a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const rows = await db
    .select({ a: blocks.userId })
    .from(blocks)
    .where(or(and(eq(blocks.userId, a), eq(blocks.blockedId, b)), and(eq(blocks.userId, b), eq(blocks.blockedId, a))))
    .limit(1);
  return rows.length > 0;
}
