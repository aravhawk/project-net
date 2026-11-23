import "server-only";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { entries, notifications, uploads, users, verifications, type Notification } from "@/lib/db/schema";
import { toMemberRef, type MemberRefRow } from "@/lib/members/refs";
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

/** Types the member muted in-app are neither listed nor counted (nor pushed, lib/push/deliver.ts). */
export const notMuted = sql`not exists (select 1 from notification_prefs p where p.user_id = ${notifications}.user_id and p.muted @> to_jsonb(${notifications}.type::text))`;

/**
 * Notifications from members who blocked, or were blocked by, the viewer are dropped, and so are those from
 * members the viewer muted (including ones created before the mute). `viewerId` may be a column
 * (`notifications.userId`) to apply the rule to many recipients at once.
 */
export const actorVisible = (viewerId: string | SQLWrapper) =>
  sql`(${notifications}.actor_id is null or (not exists (select 1 from blocks b where (b.user_id = ${viewerId} and b.blocked_id = ${notifications}.actor_id) or (b.user_id = ${notifications}.actor_id and b.blocked_id = ${viewerId})) and not exists (select 1 from mutes m where m.user_id = ${viewerId} and m.target_type = 'user' and m.target = ${notifications}.actor_id::text)))`;

/**
 * The notification's entry, when its recipient may still see it: not deleted, not hidden (unless theirs), by an author who
 * is active and not deleting their account, and by no one the recipient blocked or who blocked them. The same rule as
 * `visibleEntries` (lib/feed/queries.ts), written against the recipient column so lists, digests and pushes share it.
 */
export const entryVisibleToRecipient = sql`(${entries.deletedAt} is null and (${entries.hiddenAt} is null or ${entries.authorId} = ${notifications.userId}) and exists (select 1 from users au where au.id = ${entries.authorId} and au.status = 'active' and au.deletion_requested_at is null) and not exists (select 1 from blocks eb where (eb.user_id = ${notifications.userId} and eb.blocked_id = ${entries.authorId}) or (eb.user_id = ${entries.authorId} and eb.blocked_id = ${notifications.userId})))`;

/**
 * The same rule for a notification entry's parent project, joined as `alias(entries, "parent_entry")`: an update's project
 * title is shown only when the recipient may see that project too, otherwise the notification reads with a generic name.
 */
export const parentVisibleToRecipient = sql`(parent_entry.deleted_at is null and (parent_entry.hidden_at is null or parent_entry.author_id = ${notifications.userId}) and exists (select 1 from users pa where pa.id = parent_entry.author_id and pa.status = 'active' and pa.deletion_requested_at is null) and not exists (select 1 from blocks pb where (pb.user_id = ${notifications.userId} and pb.blocked_id = parent_entry.author_id) or (pb.user_id = parent_entry.author_id and pb.blocked_id = ${notifications.userId})))`;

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
  const actorAvatar = alias(uploads, "actor_avatar");
  const rows = await db
    .select({
      n: notifications,
      at: sql<string>`to_char(${notifications.createdAt} at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'`,
      entryId: entries.id,
      entryTitle: entries.title,
      entryKind: entries.kind,
      parentTitle: parent.title,
      // The actor's display ref is joined in (as hydrateEntryCards does for authors) rather than loaded after the list.
      actor: {
        id: users.id,
        handle: users.handle,
        legalName: users.legalName,
        memberNo: users.memberNo,
        avatarUploadId: users.avatarUploadId,
        avatarStatus: actorAvatar.status,
        verified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
      },
    })
    .from(notifications)
    .leftJoin(entries, and(eq(entries.id, notifications.entryId), entryVisibleToRecipient))
    .leftJoin(parent, and(eq(parent.id, entries.parentId), parentVisibleToRecipient))
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(actorAvatar, eq(actorAvatar.id, users.avatarUploadId))
    .where(
      and(
        mine(userId),
        // Implied by the condition below; stated on its own, it gives the index scan a range to start from.
        cur ? sql`${notifications.createdAt} <= ${cur.at}::timestamptz` : undefined,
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
  const items = page.map((r): NotificationItem => {
    // A joined actor has every column set (they are not null in the table); no row (no actor) leaves them all null.
    const actor = r.actor?.id ? toMemberRef(r.actor as MemberRefRow) : null;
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
