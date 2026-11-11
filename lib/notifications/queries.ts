import "server-only";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { entries, notifications, type Notification } from "@/lib/db/schema";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import { describeNotification, notificationHref, type NotificationParts } from "./text";

export const NOTIFICATION_PAGE = 40;

export type NotificationItem = {
  id: string;
  type: Notification["type"];
  createdAt: Date;
  read: boolean;
  actor: MemberRef | null;
  parts: NotificationParts;
  /** Null when the target is gone (deleted or hidden). */
  href: string | null;
};

/** Types the member muted in-app are neither listed nor counted. */
const notMuted = sql`not exists (select 1 from notification_prefs p where p.user_id = ${notifications}.user_id and p.muted @> to_jsonb(${notifications}.type::text))`;

/**
 * Notifications from members who blocked, or were blocked by, the viewer are dropped, and so are those from
 * members the viewer muted (including ones created before the mute).
 */
const actorVisible = (viewerId: string) =>
  sql`(${notifications}.actor_id is null or (not exists (select 1 from blocks b where (b.user_id = ${viewerId} and b.blocked_id = ${notifications}.actor_id) or (b.user_id = ${notifications}.actor_id and b.blocked_id = ${viewerId})) and not exists (select 1 from mutes m where m.user_id = ${viewerId} and m.target_type = 'user' and m.target = ${notifications}.actor_id::text)))`;

const mine = (userId: string): SQL =>
  and(eq(notifications.userId, userId), notMuted, actorVisible(userId)) as SQL;

export async function unreadCount(db: DbOrTx, userId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(notifications)
    .where(and(mine(userId), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

const TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}\+00$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listNotifications(
  db: DbOrTx,
  userId: string,
  opts: { cursor?: string | null; limit?: number } = {},
): Promise<{ items: NotificationItem[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? NOTIFICATION_PAGE, 1), 100);
  let cur: { at: string; id: string } | null = null;
  if (opts.cursor) {
    try {
      const [at, id] = Buffer.from(opts.cursor, "base64url").toString("utf8").split("|");
      if (at && id && TS.test(at) && UUID.test(id)) cur = { at, id };
    } catch {
      cur = null;
    }
  }
  const parent = alias(entries, "parent_entry");
  const rows = await db
    .select({
      n: notifications,
      at: sql<string>`to_char(${notifications.createdAt} at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'`,
      entryId: entries.id,
      entryTitle: entries.title,
      entryKind: entries.kind,
      parentTitle: parent.title,
    })
    .from(notifications)
    .leftJoin(
      entries,
      and(
        eq(entries.id, notifications.entryId),
        isNull(entries.deletedAt),
        or(isNull(entries.hiddenAt), eq(entries.authorId, userId)),
      ),
    )
    .leftJoin(parent, eq(parent.id, entries.parentId))
    .where(
      and(
        mine(userId),
        cur
          ? or(
              sql`${notifications.createdAt} < ${cur.at}::timestamptz`,
              and(sql`${notifications.createdAt} = ${cur.at}::timestamptz`, sql`${notifications.id} > ${cur.id}::uuid`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), asc(notifications.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const refs = await loadMemberRefs(
    db,
    page.map((r) => r.n.actorId).filter((x): x is string => Boolean(x)),
  );
  const items = page.map((r): NotificationItem => {
    const actor = r.n.actorId ? (refs.get(r.n.actorId) ?? null) : null;
    const available = Boolean(r.n.entryId) ? Boolean(r.entryId) : true;
    const entryTitle =
      r.n.type === "project_update" && r.entryKind === "update" ? (r.parentTitle ?? r.entryTitle) : (r.entryTitle ?? r.parentTitle);
    const parts = describeNotification({
      type: r.n.type,
      actorName: actor?.legalName ?? (r.n.actorId ? "A former member" : null),
      entryTitle,
      entryKind: r.entryKind,
      data: r.n.data,
    });
    return {
      id: r.n.id,
      type: r.n.type,
      createdAt: r.n.createdAt,
      read: Boolean(r.n.readAt),
      actor,
      parts,
      href: available
        ? notificationHref({ type: r.n.type, entryId: r.n.entryId, actorHandle: actor?.handle ?? null, commentId: r.n.commentId })
        : null,
    };
  });
  const last = page[page.length - 1];
  return {
    items,
    nextCursor: rows.length > limit && last ? Buffer.from(`${last.at}|${last.n.id}`).toString("base64url") : null,
  };
}

/** Mark specific notifications read (only the viewer's own). */
export async function markRead(db: DbOrTx, userId: string, ids: string[]) {
  if (ids.length === 0) return;
  await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), inArray(notifications.id, ids)));
}

export async function markAllRead(db: DbOrTx, userId: string) {
  await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
}
