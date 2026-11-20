import "server-only";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@/lib/db";
import { entries, notificationPrefs, notifications, users } from "@/lib/db/schema";
import { APP_NAME, APP_URL } from "@/lib/env";
import { loadMemberRefs } from "@/lib/members/refs";
import { entryVisibleToRecipient } from "./queries";
import { describeNotification, notificationHref, plainSentence } from "./text";

export type Mailer = (m: { to: string; subject: string; text: string; html: string }) => Promise<unknown>;

const WINDOW_DAYS = 14;
const MAX_LISTED = 15;
const MAX_MEMBERS_PER_RUN = 200;

export type DigestLine = { sentence: string; url: string };

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Compose one plain, readable digest. Pure; used by the cron job and tests. */
export function composeDigest(opts: {
  name: string;
  lines: DigestLine[];
  total: number;
  frequency: "daily" | "weekly";
  baseUrl?: string;
}) {
  const base = (opts.baseUrl ?? APP_URL).replace(/\/$/, "");
  const first = opts.name.trim().split(/\s+/)[0] || "there";
  const count = opts.total;
  const subject = `${count} ${count === 1 ? "notification" : "notifications"} waiting on ${APP_NAME}`;
  const more = count - opts.lines.length;
  const period = opts.frequency === "weekly" ? "this week" : "since yesterday";

  const text = [
    `Hello ${first},`,
    "",
    `Here is what happened ${period} that you haven’t seen yet.`,
    "",
    ...opts.lines.flatMap((l) => [l.sentence, `${base}${l.url}`, ""]),
    ...(more > 0 ? [`And ${more} more.`, ""] : []),
    `Open all of it: ${base}/notifications`,
    "",
    `You get this ${opts.frequency} digest because of your notification settings. Change how often, or turn it off, at ${base}/settings`,
  ].join("\n");

  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f3f2ee;color:#1a1c26;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.55">
<div style="max-width:560px;margin:0 auto">
<p style="margin:0 0 12px">Hello ${esc(first)},</p>
<p style="margin:0 0 20px">Here is what happened ${period} that you haven’t seen yet.</p>
<ul style="margin:0 0 20px;padding:0;list-style:none">
${opts.lines
  .map(
    (l) =>
      `<li style="padding:10px 0;border-top:1px solid #dcdad2"><a href="${esc(base + l.url)}" style="color:#1a1c26;text-decoration:none">${esc(l.sentence)}</a></li>`,
  )
  .join("\n")}
</ul>
${more > 0 ? `<p style="margin:0 0 12px">And ${more} more.</p>` : ""}
<p style="margin:0 0 24px"><a href="${esc(base)}/notifications" style="color:#2740b8">Open all of it</a></p>
<p style="margin:0;color:#5b5f6b;font-size:13px">You get this ${opts.frequency} digest because of your notification settings. <a href="${esc(base)}/settings" style="color:#5b5f6b">Change how often, or turn it off</a>.</p>
</div></body></html>`;

  return { subject, text, html };
}

export type DigestResult = { considered: number; sent: number; failed: number; skipped: number };

/**
 * Send one digest per member with unread, un-emailed notifications, honoring notification_prefs
 * (default daily; weekly digests go out on Mondays UTC; off never). Marks emailed_at after a successful send.
 */
export async function runDigest(db: Db, send: Mailer, now = new Date()): Promise<DigestResult> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86400_000);
  const isMonday = now.getUTCDay() === 1;

  const muted = sql`not exists (select 1 from notification_prefs p where p.user_id = ${notifications}.user_id and p.muted @> to_jsonb(${notifications}.type::text))`;
  const actorOk = sql`(${notifications}.actor_id is null or (not exists (select 1 from blocks b where (b.user_id = ${notifications}.user_id and b.blocked_id = ${notifications}.actor_id) or (b.user_id = ${notifications}.actor_id and b.blocked_id = ${notifications}.user_id)) and not exists (select 1 from mutes m where m.user_id = ${notifications}.user_id and m.target_type = 'user' and m.target = ${notifications}.actor_id::text)))`;
  const pending = and(
    isNull(notifications.readAt),
    isNull(notifications.emailedAt),
    gt(notifications.createdAt, since),
    muted,
    actorOk,
  );

  const members = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.legalName,
      digest: sql<string>`coalesce(${notificationPrefs.emailDigest}, 'daily')`,
    })
    .from(users)
    .leftJoin(notificationPrefs, eq(notificationPrefs.userId, users.id))
    .where(
      and(
        eq(users.status, "active"),
        sql`exists (select 1 from ${notifications} where ${notifications}.user_id = ${users}.id and ${pending})`,
      ),
    )
    .limit(MAX_MEMBERS_PER_RUN);

  const due = members.filter((m) => m.digest === "daily" || (m.digest === "weekly" && isMonday));
  const result: DigestResult = { considered: members.length, sent: 0, failed: 0, skipped: members.length - due.length };
  if (due.length === 0) return result;

  const parent = alias(entries, "parent_entry");
  const rows = await db
    .select({
      n: notifications,
      entryTitle: entries.title,
      entryKind: entries.kind,
      parentTitle: parent.title,
      available: sql<boolean>`${entries.id} is not null`,
    })
    .from(notifications)
    .leftJoin(entries, and(eq(entries.id, notifications.entryId), entryVisibleToRecipient))
    .leftJoin(parent, eq(parent.id, entries.parentId))
    .where(
      and(
        inArray(
          notifications.userId,
          due.map((m) => m.id),
        ),
        pending,
      ),
    )
    .orderBy(sql`${notifications.createdAt} desc`);

  const actors = await loadMemberRefs(
    db,
    rows.map((r) => r.n.actorId).filter((x): x is string => Boolean(x)),
  );

  for (const m of due) {
    const mine = rows.filter((r) => r.n.userId === m.id);
    if (mine.length === 0) continue;
    const lines: DigestLine[] = mine
      .filter((r) => !r.n.entryId || r.available)
      .map((r) => {
        const actor = r.n.actorId ? actors.get(r.n.actorId) : null;
        const title = r.n.type === "project_update" && r.entryKind === "update" ? (r.parentTitle ?? r.entryTitle) : (r.entryTitle ?? r.parentTitle);
        const parts = describeNotification({
          type: r.n.type,
          actorName: actor?.legalName ?? (r.n.actorId ? "A former member" : null),
          entryTitle: title,
          data: r.n.data,
        });
        return {
          sentence: plainSentence(parts),
          url: notificationHref({ type: r.n.type, entryId: r.n.entryId, actorHandle: actor?.handle ?? null, commentId: r.n.commentId }),
        };
      });
    if (lines.length === 0) continue;
    const mail = composeDigest({
      name: m.name,
      lines: lines.slice(0, MAX_LISTED),
      total: lines.length,
      frequency: m.digest === "weekly" ? "weekly" : "daily",
    });
    try {
      await send({ to: m.email, ...mail });
    } catch (err) {
      console.error("digest send failed", m.id, err);
      result.failed += 1;
      continue;
    }
    await db
      .update(notifications)
      .set({ emailedAt: now })
      .where(
        inArray(
          notifications.id,
          mine.map((r) => r.n.id),
        ),
      );
    result.sent += 1;
  }
  return result;
}
