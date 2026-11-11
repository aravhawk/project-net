import "server-only";
import { and, eq, or } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { blocks, follows, users } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";

/** Block a member. Idempotent. Removes follows in both directions. */
export async function blockMember(db: Db, viewerId: string, targetId: string) {
  if (viewerId === targetId) throw new UserError("You can’t block yourself.", "invalid");
  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
  if (!target) throw new UserError("This member isn’t available.", "not_found");
  await db.transaction(async (tx) => {
    await tx.insert(blocks).values({ userId: viewerId, blockedId: targetId }).onConflictDoNothing();
    await tx
      .delete(follows)
      .where(
        or(
          and(eq(follows.followerId, viewerId), eq(follows.followeeId, targetId)),
          and(eq(follows.followerId, targetId), eq(follows.followeeId, viewerId)),
        ),
      );
  });
}

export async function unblockMember(db: DbOrTx, viewerId: string, targetId: string) {
  await db.delete(blocks).where(and(eq(blocks.userId, viewerId), eq(blocks.blockedId, targetId)));
}

/** Did the viewer block this member? (Only the blocker is ever told.) */
export async function hasBlocked(db: DbOrTx, viewerId: string, targetId: string) {
  const [row] = await db
    .select({ id: blocks.blockedId })
    .from(blocks)
    .where(and(eq(blocks.userId, viewerId), eq(blocks.blockedId, targetId)))
    .limit(1);
  return Boolean(row);
}

/** Did the member block the viewer? Their profile should look like it does not exist. */
export async function isBlockedBy(db: DbOrTx, viewerId: string, targetId: string) {
  return hasBlocked(db, targetId, viewerId);
}
