import "server-only";
import { notifications } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/db";

type NotificationType = (typeof notifications.$inferInsert)["type"];

/**
 * Create an in-app notification. Never notifies a member about their own action.
 * Email digests are assembled later by the cron job from unread, un-emailed rows.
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
  await db.insert(notifications).values({
    userId: n.userId,
    type: n.type,
    actorId: n.actorId ?? null,
    entryId: n.entryId ?? null,
    commentId: n.commentId ?? null,
    data: n.data ?? {},
  });
}
