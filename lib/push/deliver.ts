import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@/lib/db";
import { entries, notifications, pushOutbox, pushSubscriptions, users } from "@/lib/db/schema";
import { APP_NAME } from "@/lib/env";
import { actorVisible, notMuted } from "@/lib/notifications/queries";
import { describeNotification, notificationHref, plainSentence } from "@/lib/notifications/text";
import { pushConfig, type PushConfig } from "./config";
import { classifyPushStatus, PUSH_TTL_SECONDS, webPushSender, type PushOutcome, type PushSender } from "./send";

/**
 * Sends queued notifications (push_outbox) to the recipient's devices. Never runs inside the transaction that created
 * the notification: notify() only writes the outbox row, and this runs after the response (lib/push/queue.ts) or from the
 * maintenance cron, which also retries.
 *
 * A row is claimed by moving next_attempt_at forward (a lease), so the after-response call and the cron never send the
 * same row at once. Each attempt re-checks everything the in-app list checks at that moment: the recipient is active,
 * the type is not muted, the actor is not muted or blocked either way and is still active, the notification is unread,
 * and its entry still exists. A notification that fails that check is dropped.
 */

/** A row the after-response call has not claimed by then is left to the cron. */
const HEAD_START_MS = 60_000;
/** How long one attempt holds its rows before another may take them (a crashed function frees them by itself). */
const LEASE_MS = 2 * 60_000;
/** Transient failures (429, 5xx, no answer) are tried this many times, the cron spacing them out. */
export const MAX_PUSH_ATTEMPTS = 3;
const RETRY_STEP_MS = 5 * 60_000;
/** Older than this, a notification is not pushed at all: it waits in the app (and the digest). Matches the push TTL. */
const MAX_AGE_MS = PUSH_TTL_SECONDS * 1000;
const BATCH = 25;
const PARALLEL = 5;
const BODY_MAX = 180;

export type PushPayload = { title: string; body: string; url: string; tag: string };

/** What the service worker shows: the same sentence and link as the in-app notification, nothing more. */
export function pushPayload(n: { id: string; sentence: string; url: string }): PushPayload {
  const body = n.sentence.length > BODY_MAX ? `${n.sentence.slice(0, BODY_MAX - 1).trimEnd()}…` : n.sentence;
  return { title: APP_NAME, body, url: n.url, tag: n.id };
}

/** Topic header (at most 32 URL-safe characters): a retry replaces an undelivered copy of the same notification. */
export const pushTopic = (notificationId: string) => notificationId.replace(/-/g, "").slice(0, 32);

export type DeliveryResult = { claimed: number; sent: number; skipped: number; gone: number; retrying: number; failed: number; expired: number };

export async function deliverPushes(
  db: Db,
  opts: { notificationIds?: string[]; send?: PushSender; config?: PushConfig | null; now?: Date } = {},
): Promise<DeliveryResult> {
  const result: DeliveryResult = { claimed: 0, sent: 0, skipped: 0, gone: 0, retrying: 0, failed: 0, expired: 0 };
  const config = opts.config === undefined ? pushConfig() : opts.config;
  if (!config) return result;
  const send = opts.send ?? webPushSender(config);
  const now = opts.now ?? new Date();
  const targeted = opts.notificationIds !== undefined;
  if (targeted && opts.notificationIds!.length === 0) return result;

  if (!targeted) {
    const expired = await db
      .delete(pushOutbox)
      .where(lt(pushOutbox.createdAt, new Date(now.getTime() - MAX_AGE_MS)))
      .returning({ id: pushOutbox.notificationId });
    result.expired = expired.length;
  }

  // ---- claim
  const due = targeted
    ? and(inArray(pushOutbox.notificationId, opts.notificationIds!), or(isNull(pushOutbox.nextAttemptAt), lte(pushOutbox.nextAttemptAt, now)))
    : or(
        and(isNull(pushOutbox.nextAttemptAt), lt(pushOutbox.createdAt, new Date(now.getTime() - HEAD_START_MS))),
        and(isNotNull(pushOutbox.nextAttemptAt), lte(pushOutbox.nextAttemptAt, now)),
      );
  const claimable = db
    .select({ id: pushOutbox.notificationId })
    .from(pushOutbox)
    .where(due)
    .orderBy(asc(pushOutbox.createdAt))
    .limit(BATCH)
    .for("update", { skipLocked: true });
  const claimed = await db
    .update(pushOutbox)
    .set({ attempts: sql`${pushOutbox.attempts} + 1`, nextAttemptAt: new Date(now.getTime() + LEASE_MS) })
    .where(inArray(pushOutbox.notificationId, claimable))
    .returning({ id: pushOutbox.notificationId, userId: pushOutbox.userId, attempts: pushOutbox.attempts, createdAt: pushOutbox.createdAt });
  result.claimed = claimed.length;
  if (claimed.length === 0) return result;

  // ---- what may still be pushed, with the text the in-app list would show
  const recipient = alias(users, "recipient");
  const actor = alias(users, "actor");
  const parent = alias(entries, "parent_entry");
  const rows = await db
    .select({
      n: notifications,
      entryId: entries.id,
      entryTitle: entries.title,
      entryKind: entries.kind,
      parentTitle: parent.title,
      actorName: actor.legalName,
      actorHandle: actor.handle,
      actorStatus: actor.status,
    })
    .from(notifications)
    .innerJoin(recipient, and(eq(recipient.id, notifications.userId), eq(recipient.status, "active"), isNull(recipient.deletionRequestedAt)))
    .leftJoin(
      entries,
      and(
        eq(entries.id, notifications.entryId),
        isNull(entries.deletedAt),
        or(isNull(entries.hiddenAt), eq(entries.authorId, notifications.userId)),
      ),
    )
    .leftJoin(parent, eq(parent.id, entries.parentId))
    .leftJoin(actor, eq(actor.id, notifications.actorId))
    .where(
      and(
        inArray(
          notifications.id,
          claimed.map((c) => c.id),
        ),
        isNull(notifications.readAt),
        notMuted,
        actorVisible(notifications.userId),
      ),
    );
  const pushable = new Map(
    rows
      .filter((r) => (!r.n.entryId || r.entryId) && (!r.n.actorId || r.actorStatus === "active"))
      .map((r) => {
        const title =
          r.n.type === "project_update" && r.entryKind === "update" ? (r.parentTitle ?? r.entryTitle) : (r.entryTitle ?? r.parentTitle);
        const sentence = plainSentence(
          describeNotification({ type: r.n.type, actorName: r.actorName, entryTitle: title, entryKind: r.entryKind, data: r.n.data }),
        );
        const url = notificationHref({ type: r.n.type, entryId: r.n.entryId, actorHandle: r.actorHandle, commentId: r.n.commentId });
        return [r.n.id, pushPayload({ id: r.n.id, sentence, url })] as const;
      }),
  );

  const recipients = [...new Set(claimed.filter((c) => pushable.has(c.id)).map((c) => c.userId))];
  const subs = recipients.length
    ? await db
        .select({ id: pushSubscriptions.id, userId: pushSubscriptions.userId, endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh, auth: pushSubscriptions.auth })
        .from(pushSubscriptions)
        .where(inArray(pushSubscriptions.userId, recipients))
    : [];

  const done: string[] = [];
  const retry: { id: string; attempts: number }[] = [];
  const delivered = new Set<string>();
  const gone = new Set<string>();

  const deliverOne = async (row: (typeof claimed)[number]) => {
    const payload = pushable.get(row.id);
    const targets = subs.filter((s) => s.userId === row.userId);
    if (!payload || targets.length === 0) {
      result.skipped += 1;
      done.push(row.id);
      return;
    }
    const message = { payload: JSON.stringify(payload), topic: pushTopic(row.id), ttl: PUSH_TTL_SECONDS };
    const outcomes = await Promise.all(
      targets.map(async (s): Promise<PushOutcome> => {
        let outcome: PushOutcome;
        try {
          outcome = classifyPushStatus(await send(s, message));
        } catch {
          outcome = "retry";
        }
        if (outcome === "sent") delivered.add(s.id);
        else if (outcome === "gone") gone.add(s.id);
        else if (outcome === "rejected") console.error("push rejected by the push service", { subscription: s.id });
        return outcome;
      }),
    );
    if (outcomes.includes("sent")) result.sent += 1;
    // A device that answered 429 or 5xx gets the whole notification again on the retry. Devices that already have it
    // replace it silently: the service worker shows it under the notification id as its tag.
    if (outcomes.includes("retry") && row.attempts < MAX_PUSH_ATTEMPTS && now.getTime() - row.createdAt.getTime() < MAX_AGE_MS) {
      result.retrying += 1;
      retry.push({ id: row.id, attempts: row.attempts });
    } else {
      // Every device gone is not a failure (the rows are deleted below); a rejection or an exhausted retry is.
      if (!outcomes.includes("sent") && outcomes.some((o) => o === "rejected" || o === "retry")) result.failed += 1;
      done.push(row.id);
    }
  };

  for (let i = 0; i < claimed.length; i += PARALLEL) await Promise.all(claimed.slice(i, i + PARALLEL).map(deliverOne));

  // ---- bookkeeping
  result.gone = gone.size;
  if (gone.size) await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, [...gone]));
  if (delivered.size) await db.update(pushSubscriptions).set({ lastSuccessAt: now }).where(inArray(pushSubscriptions.id, [...delivered]));
  if (done.length) await db.delete(pushOutbox).where(inArray(pushOutbox.notificationId, done));
  for (const r of retry) {
    await db
      .update(pushOutbox)
      .set({ nextAttemptAt: new Date(now.getTime() + RETRY_STEP_MS * r.attempts) })
      .where(eq(pushOutbox.notificationId, r.id));
  }
  return result;
}
