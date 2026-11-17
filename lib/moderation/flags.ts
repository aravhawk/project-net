import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db";
import { comments, entries, flags, flagReasonEnum, users } from "@/lib/db/schema";
import { FLAG_HIDE_THRESHOLD } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import { rateLimit } from "@/lib/rate-limit";
import { assertCanModerateContent, loadActor } from "./authz";
import { modMessage } from "./messages";

export const FLAG_REASONS = flagReasonEnum.enumValues;
export type FlagReason = (typeof FLAG_REASONS)[number];
export type FlagTargetType = "entry" | "comment";
export const FLAG_DETAIL_MAX = 500;
/** A flagger with at least this many upheld flags in the past counts for more. */
const TRUSTED_FLAGGER_UPHELD = 3;

type Target = { id: string; entryId: string; authorId: string; hiddenAt: Date | null };

/** Load and row-lock the flagged entry or comment so flag counting for one target is serialized. */
async function lockTarget(tx: Tx, type: FlagTargetType, id: string, includeDeleted = false): Promise<Target> {
  if (type === "entry") {
    const [e] = await tx
      .select({ id: entries.id, authorId: entries.authorId, hiddenAt: entries.hiddenAt })
      .from(entries)
      .where(and(eq(entries.id, id), includeDeleted ? undefined : isNull(entries.deletedAt)))
      .for("update");
    if (!e) throw new UserError("That entry is no longer available.", "not_found");
    return { id: e.id, entryId: e.id, authorId: e.authorId, hiddenAt: e.hiddenAt };
  }
  const [c] = await tx
    .select({ id: comments.id, entryId: comments.entryId, authorId: comments.authorId, hiddenAt: comments.hiddenAt })
    .from(comments)
    .where(and(eq(comments.id, id), includeDeleted ? undefined : isNull(comments.deletedAt)))
    .for("update");
  if (!c) throw new UserError("That comment is no longer available.", "not_found");
  return c;
}

async function setHidden(tx: Tx, type: FlagTargetType, id: string, hidden: boolean): Promise<boolean> {
  const table = type === "entry" ? entries : comments;
  const guard = hidden ? isNull(table.hiddenAt) : sql`${table.hiddenAt} is not null`;
  const rows = await tx
    .update(table)
    .set({ hiddenAt: hidden ? new Date() : null })
    .where(and(eq(table.id, id), guard))
    .returning({ id: table.id });
  return rows.length > 0;
}

function notifyAuthor(tx: Tx, type: FlagTargetType, target: Target, action: "hidden" | "restored" | "upheld") {
  return notify(tx, {
    userId: target.authorId,
    type: "moderation",
    entryId: target.entryId,
    commentId: type === "comment" ? target.id : null,
    data: { action, targetType: type, message: modMessage[action](type) },
  });
}

/**
 * How much one flagger's report counts: 0 when they are the subject's direct inviter or invitee (lineage can't
 * brigade), 1.5 for flaggers with 3 or more upheld flags, otherwise 1.
 */
export async function flaggerWeight(
  tx: Tx,
  flagger: { id: string; invitedById: string | null },
  subject: { id: string; invitedById: string | null },
): Promise<number> {
  if (subject.invitedById === flagger.id || flagger.invitedById === subject.id) return 0;
  const [{ upheld }] = await tx
    .select({ upheld: sql<number>`count(*)`.mapWith(Number) })
    .from(flags)
    .where(and(eq(flags.userId, flagger.id), eq(flags.outcome, "upheld")));
  return upheld >= TRUSTED_FLAGGER_UPHELD ? 1.5 : 1;
}

/**
 * Flag an entry or comment. Weighting (SPEC 5): 0 when the flagger is the author's direct inviter or invitee
 * (lineage can't brigade), 1.5 for flaggers with 3 or more upheld flags, otherwise 1. Flagging your own content is not allowed.
 * When open weight reaches FLAG_HIDE_THRESHOLD the item is hidden pending review, except administrators' content, which is only queued.
 */
export async function flagContent(
  db: Db,
  flaggerId: string,
  input: { targetType: FlagTargetType; targetId: string; reason: FlagReason; detail?: string | null },
): Promise<{ hidden: boolean }> {
  const detail = input.detail?.trim() || null;
  if (!FLAG_REASONS.includes(input.reason)) throw new UserError("Choose a reason.", "invalid");
  if (detail && detail.length > FLAG_DETAIL_MAX) throw new UserError(`Keep the note under ${FLAG_DETAIL_MAX} characters.`, "invalid");

  const [flagger] = await db.select().from(users).where(eq(users.id, flaggerId)).limit(1);
  if (!flagger || flagger.status !== "active") throw new UserError("Your account can’t flag content right now.", "forbidden");
  await rateLimit(db, "flag", flagger.id);

  return db.transaction(async (tx) => {
    const target = await lockTarget(tx, input.targetType, input.targetId);
    if (target.authorId === flagger.id) throw new UserError("You can’t flag your own content.", "forbidden");

    const [author] = await tx.select({ id: users.id, role: users.role, invitedById: users.invitedById }).from(users).where(eq(users.id, target.authorId));
    if (!author) throw new UserError("That content is no longer available.", "not_found");

    const weight = await flaggerWeight(tx, flagger, author);

    const inserted = await tx
      .insert(flags)
      .values({ targetType: input.targetType, targetId: input.targetId, userId: flagger.id, reason: input.reason, detail, weight })
      .onConflictDoNothing()
      .returning({ id: flags.id });
    if (inserted.length === 0) throw new UserError("You’ve already flagged this.", "duplicate");

    await audit(tx, flagger.id, "flag.create", { type: input.targetType, id: input.targetId }, { reason: input.reason, weight });

    const [{ total }] = await tx
      .select({ total: sql<number>`coalesce(sum(${flags.weight}), 0)`.mapWith(Number) })
      .from(flags)
      .where(and(eq(flags.targetType, input.targetType), eq(flags.targetId, input.targetId), isNull(flags.resolvedAt)));

    let hidden = target.hiddenAt !== null;
    if (!hidden && total >= FLAG_HIDE_THRESHOLD && author.role !== "founder") {
      hidden = await setHidden(tx, input.targetType, input.targetId, true);
      if (hidden) {
        await notifyAuthor(tx, input.targetType, target, "hidden");
        await audit(tx, null, "flag.auto_hide", { type: input.targetType, id: input.targetId }, { weight: total, threshold: FLAG_HIDE_THRESHOLD });
      }
    }
    return { hidden };
  });
}

/**
 * Staff resolution of all open flags on a target. Upheld keeps (or applies) the hide; dismissed restores the item and
 * tells the author. Every flag on the target receives the outcome and resolver.
 */
export async function resolveFlags(
  db: Db,
  actorId: string,
  input: { targetType: FlagTargetType; targetId: string; outcome: "upheld" | "dismissed" },
) {
  const actor = await loadActor(db, actorId, "staff");
  return db.transaction(async (tx) => {
    const target = await lockTarget(tx, input.targetType, input.targetId, true);
    const [author] = await tx.select({ role: users.role }).from(users).where(eq(users.id, target.authorId));
    assertCanModerateContent(actor, author?.role ?? "member");

    const resolved = await tx
      .update(flags)
      .set({ outcome: input.outcome, resolvedById: actor.id, resolvedAt: new Date() })
      .where(and(eq(flags.targetType, input.targetType), eq(flags.targetId, input.targetId), isNull(flags.resolvedAt)))
      .returning({ id: flags.id, userId: flags.userId });
    if (resolved.length === 0) throw new UserError("These flags were already resolved.", "conflict");

    if (input.outcome === "upheld") {
      const newlyHidden = await setHidden(tx, input.targetType, input.targetId, true);
      await notifyAuthor(tx, input.targetType, target, newlyHidden ? "hidden" : "upheld");
    } else if (await setHidden(tx, input.targetType, input.targetId, false)) {
      await notifyAuthor(tx, input.targetType, target, "restored");
    }
    await audit(tx, actor.id, input.outcome === "upheld" ? "flag.uphold" : "flag.dismiss", { type: input.targetType, id: input.targetId }, {
      flags: resolved.length,
      flaggerIds: resolved.map((r) => r.userId),
    });
    return { resolved: resolved.length };
  });
}

/** Manual hide or restore from the console without resolving flags. */
export async function setContentHidden(
  db: Db,
  actorId: string,
  input: { targetType: FlagTargetType; targetId: string; hidden: boolean },
) {
  const actor = await loadActor(db, actorId, "staff");
  return db.transaction(async (tx) => {
    const target = await lockTarget(tx, input.targetType, input.targetId, true);
    const [author] = await tx.select({ role: users.role }).from(users).where(eq(users.id, target.authorId));
    assertCanModerateContent(actor, author?.role ?? "member");
    const changed = await setHidden(tx, input.targetType, input.targetId, input.hidden);
    if (!changed) return { changed: false };
    await notifyAuthor(tx, input.targetType, target, input.hidden ? "hidden" : "restored");
    await audit(tx, actor.id, `${input.targetType}.${input.hidden ? "hide" : "restore"}`, { type: input.targetType, id: input.targetId }, { manual: true });
    return { changed: true };
  });
}
