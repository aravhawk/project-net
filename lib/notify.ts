import "server-only";
import { and, eq } from "drizzle-orm";
import { mutes, notifications } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/db";
import { queuePush } from "@/lib/push/queue";

type NotificationType = (typeof notifications.$inferInsert)["type"];

/**
 * Create an in-app notification. Never notifies a member about their own action, and never notifies a member
 * about an actor they muted (the muted side is not told).
 * Email digests are assembled later by the cron job from unread, un-emailed rows. A member with push turned on gets
 * an outbox row too; it is sent after the response, never inside the caller's transaction (lib/push/queue.ts).
 */
export async function notify(
  db: DbOrTx,
  n: {
    userId: string;
    type: NotificationType;
    actorId?: string | null;
    entryId?: string | null;
    commentId?: string | null;
    data?: Record<string, unknown>;
  },
) {
  if (n.actorId && n.actorId === n.userId) return;
  if (n.actorId) {
    const [muted] = await db
      .select({ t: mutes.target })
      .from(mutes)
      .where(and(eq(mutes.userId, n.userId), eq(mutes.targetType, "user"), eq(mutes.target, n.actorId)))
      .limit(1);
    if (muted) return;
  }
  const [row] = await db
    .insert(notifications)
    .values({
      userId: n.userId,
      type: n.type,
      actorId: n.actorId ?? null,
      entryId: n.entryId ?? null,
      commentId: n.commentId ?? null,
      data: n.data ?? {},
    })
    .returning({ id: notifications.id });
  await queuePush(db, row.id, n.userId);
}
