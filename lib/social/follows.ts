import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { blocks, follows, users } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { rateLimit } from "@/lib/rate-limit";

/** True when either member has blocked the other. */
export async function isBlockedEitherWay(db: DbOrTx, a: string, b: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(blocks)
    .where(
      sql`(${blocks.userId} = ${a} and ${blocks.blockedId} = ${b}) or (${blocks.userId} = ${b} and ${blocks.blockedId} = ${a})`,
    );
  return (row?.n ?? 0) > 0;
}

/**
 * Follow a member. Idempotent: following twice neither consumes rate limit nor notifies again.
 * Rate limit and notification happen in the same transaction as the insert.
 */
export async function followMember(db: Db, viewerId: string, targetId: string) {
  if (viewerId === targetId) throw new UserError("You can’t follow yourself.", "invalid");
  const [target] = await db.select({ status: users.status }).from(users).where(eq(users.id, targetId)).limit(1);
  if (!target || target.status !== "active") throw new UserError("This member isn’t available.", "not_found");
  if (await isBlockedEitherWay(db, viewerId, targetId)) throw new UserError("You can’t follow this member.", "blocked");

  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(follows)
      .values({ followerId: viewerId, followeeId: targetId })
      .onConflictDoNothing()
      .returning({ id: follows.followeeId });
    if (inserted.length === 0) return;
    await rateLimit(tx, "follow", viewerId);
    await notify(tx, { userId: targetId, type: "follow", actorId: viewerId });
  });
}

export async function unfollowMember(db: DbOrTx, viewerId: string, targetId: string) {
  await db.delete(follows).where(and(eq(follows.followerId, viewerId), eq(follows.followeeId, targetId)));
}

export async function isFollowing(db: DbOrTx, viewerId: string, targetId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(follows)
    .where(and(eq(follows.followerId, viewerId), eq(follows.followeeId, targetId)));
  return (row?.n ?? 0) > 0;
}

/** Private counts, only ever shown to the profile owner. */
export async function getFollowCounts(db: DbOrTx, userId: string) {
  const count = sql<number>`count(*)`.mapWith(Number);
  const [followers, following] = await Promise.all([
    db.select({ n: count }).from(follows).where(eq(follows.followeeId, userId)),
    db.select({ n: count }).from(follows).where(eq(follows.followerId, userId)),
  ]);
  return { followers: followers[0]?.n ?? 0, following: following[0]?.n ?? 0 };
}
