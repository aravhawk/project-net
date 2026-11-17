import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db";
import { appeals, invites, nameReviews, slotGrants, users, verifications, type User } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import { assertCanActOnMember, loadActor } from "./authz";
import { modMessage } from "./messages";

export const REASON_MAX = 500;

export function cleanReason(reason: string | null | undefined, required = true): string {
  const r = (reason ?? "").trim();
  if (required && r.length < 3) throw new UserError("Add a short reason. It is kept in the audit log.", "invalid");
  if (r.length > REASON_MAX) throw new UserError(`Keep the reason under ${REASON_MAX} characters.`, "invalid");
  return r;
}

/**
 * Row-lock the target member and enforce who may act on whom. Deleted accounts are tombstones kept only for invite
 * lineage: nothing can be done to them.
 */
export async function lockTarget(tx: Tx, actor: User, targetId: string): Promise<User> {
  const [target] = await tx.select().from(users).where(eq(users.id, targetId)).for("update");
  if (!target) throw new UserError("That member doesn’t exist.", "not_found");
  if (target.status === "deleted") throw new UserError("This account was deleted. Nothing can be changed.", "invalid");
  assertCanActOnMember(actor, target);
  return target;
}

/** Warn inside an open transaction (also used when a report is resolved with a warning). */
export async function applyWarn(tx: Tx, actor: User, target: User, reason: string) {
  if (target.status === "banned") throw new UserError("This member is already banned.", "invalid");
  await notify(tx, {
    userId: target.id,
    type: "moderation",
    actorId: null,
    data: { action: "warning", reason, message: modMessage.warning(reason) },
  });
  await audit(tx, actor.id, "user.warn", { type: "user", id: target.id }, { reason });
}

/** Suspend inside an open transaction. The reason is shown to the member and kept in the audit log. */
export async function applySuspend(tx: Tx, actor: User, target: User, reason: string) {
  if (target.status === "banned") throw new UserError("This member is banned.", "invalid");
  if (target.status === "suspended") throw new UserError("This member is already suspended.", "invalid");
  await tx.update(users).set({ status: "suspended" }).where(eq(users.id, target.id));
  await notify(tx, {
    userId: target.id,
    type: "moderation",
    actorId: null,
    data: { action: "suspended", reason, message: modMessage.suspended(reason) },
  });
  await audit(tx, actor.id, "user.suspend", { type: "user", id: target.id }, { reason, from: target.status });
}

/** Send a formal warning (an in-app notification) and record it. */
export async function warnMember(db: Db, actorId: string, targetId: string, reasonInput: string) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(reasonInput);
  await db.transaction(async (tx) => applyWarn(tx, actor, await lockTarget(tx, actor, targetId), reason));
}

export async function suspendMember(db: Db, actorId: string, targetId: string, reasonInput: string) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(reasonInput);
  await db.transaction(async (tx) => applySuspend(tx, actor, await lockTarget(tx, actor, targetId), reason));
}

export type ReinstateOptions = {
  reason: string;
  /** Set when an appeal is what reinstated the member: that appeal records the response, others are closed quietly. */
  appeal?: { id: string; response: string | null };
};

/**
 * Lift a suspension or a ban inside an open transaction. Back to active when the member had been activated before,
 * otherwise back to pending verification. Suspensions can be lifted by any staff member, bans only by an administrator.
 * Closes any appeal still waiting, notifies the member and audits. Open invites deleted by a ban stay deleted and
 * a slot taken from the inviter is not given back automatically (an administrator can do that from Invite slots).
 */
export async function reinstateInTx(tx: Tx, actor: User, target: User, opts: ReinstateOptions) {
  const banned = target.status === "banned";
  if (!banned && target.status !== "suspended") throw new UserError("This member isn’t suspended or banned.", "invalid");
  if (banned && actor.role !== "founder") throw new UserError("Only an administrator can lift a ban.", "forbidden");

  const next = target.activatedAt ? "active" : "pending_verification";
  const patch: Partial<typeof users.$inferInsert> = { status: next };
  // A name rejection is what suspended them: reinstating is a staff decision that the name stands.
  if (target.nameStatus === "rejected") patch.nameStatus = "approved";
  await tx.update(users).set(patch).where(eq(users.id, target.id));

  const now = new Date();
  if (opts.appeal) {
    await tx
      .update(appeals)
      .set({ status: "approved", response: opts.appeal.response, reviewedById: actor.id, reviewedAt: now })
      .where(and(eq(appeals.id, opts.appeal.id), eq(appeals.status, "pending")));
  }
  await tx
    .update(appeals)
    .set({ status: "approved", reviewedById: actor.id, reviewedAt: now })
    .where(and(eq(appeals.userId, target.id), eq(appeals.status, "pending")));

  await notify(tx, {
    userId: target.id,
    type: "moderation",
    actorId: null,
    data: {
      action: banned ? "unbanned" : "unsuspended",
      message: opts.appeal ? modMessage.appealApproved : banned ? modMessage.unbanned : modMessage.unsuspended,
      ...(opts.appeal?.response ? { response: opts.appeal.response } : {}),
    },
  });
  await audit(tx, actor.id, banned ? "user.unban" : "user.unsuspend", { type: "user", id: target.id }, {
    reason: opts.reason || null,
    from: target.status,
    to: next,
    ...(opts.appeal ? { appealId: opts.appeal.id } : {}),
    ...(patch.nameStatus ? { nameStatus: "rejected to approved" } : {}),
  });
  return { status: next };
}

/** Staff reinstate a suspended member. The note is optional and goes in the audit log. */
export async function unsuspendMember(db: Db, actorId: string, targetId: string, reasonInput?: string) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(reasonInput, false);
  await db.transaction(async (tx) => {
    const target = await lockTarget(tx, actor, targetId);
    if (target.status !== "suspended") throw new UserError("This member isn’t suspended.", "invalid");
    await reinstateInTx(tx, actor, target, { reason });
  });
}

/** Administrators only. Lifts a ban. The reason is mandatory, audited, and the member is told. */
export async function liftBan(db: Db, actorId: string, targetId: string, reasonInput: string) {
  const actor = await loadActor(db, actorId, "founder");
  const reason = cleanReason(reasonInput);
  await db.transaction(async (tx) => {
    const target = await lockTarget(tx, actor, targetId);
    if (target.status !== "banned") throw new UserError("This member isn’t banned.", "invalid");
    await reinstateInTx(tx, actor, target, { reason });
  });
}

export type BanOptions = {
  reason: string;
  /** Spam or abuse ban: the inviter permanently loses one invite slot (SPEC 3, accountability). Admin discretion. */
  penalizeInviter?: boolean;
};

/**
 * Ban a member. Revokes their open invites so no new accounts can enter through them, tells their inviter,
 * and optionally takes one slot from the inviter (slot_grants -1 and users.extra_slots - 1). Everything is
 * audited. Only an administrator can lift a ban later (liftBan).
 *
 * Accountability cascade (SPEC 3): the inviter is told, neutrally, that someone they invited was removed. The message
 * carries no name and no reason. A slot is taken only for a spam or abuse ban (penalizeInviter), never from an administrator.
 */
export async function banMember(db: Db, actorId: string, targetId: string, opts: BanOptions) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(opts.reason);
  return db.transaction(async (tx) => {
    const target = await lockTarget(tx, actor, targetId);
    if (target.status === "banned") throw new UserError("This member is already banned.", "invalid");

    await tx.update(users).set({ status: "banned" }).where(eq(users.id, target.id));
    // A banned member's unaccepted invitations are deleted (nothing is kept) so nobody can join under them.
    const revoked = await tx
      .delete(invites)
      .where(and(eq(invites.issuerId, target.id), eq(invites.status, "open")))
      .returning({ id: invites.id });

    let penalized = false;
    if (target.invitedById) {
      const [inviter] = await tx.select().from(users).where(eq(users.id, target.invitedById)).for("update");
      if (inviter) {
        // Administrators are never changed through the console, so no slot is taken from them.
        if (opts.penalizeInviter && inviter.role !== "founder") {
          await tx.insert(slotGrants).values({
            userId: inviter.id,
            delta: -1,
            reason: `Invited @${target.handle}, who was banned for abuse`,
            grantedById: actor.id,
          });
          await tx.update(users).set({ extraSlots: sql`${users.extraSlots} - 1` }).where(eq(users.id, inviter.id));
          penalized = true;
        }
        // A banned or deleted inviter can't read it, and there is nobody to tell.
        if (inviter.status !== "banned" && inviter.status !== "deleted") {
          await notify(tx, {
            userId: inviter.id,
            type: "moderation",
            actorId: null,
            data: {
              action: penalized ? "invitee_banned_penalty" : "invitee_banned",
              message: penalized ? modMessage.inviteePenalty : modMessage.inviteeRemoved,
            },
          });
        }
      }
    }

    await audit(tx, actor.id, "user.ban", { type: "user", id: target.id }, {
      reason,
      from: target.status,
      revokedInvites: revoked.length,
      inviterId: target.invitedById,
      inviterPenalized: penalized,
    });
    return { revokedInvites: revoked.length, inviterPenalized: penalized };
  });
}

/**
 * Resolve a name review. Approve marks the name approved (and activates a pending member who already holds a verified
 * credential, SPEC 3.1). Reject marks it rejected, suspends the member and tells them. Never auto-rejects on profanity:
 * this is a human decision.
 */
export async function reviewName(db: Db, actorId: string, reviewId: string, outcome: "approved" | "rejected") {
  const actor = await loadActor(db, actorId, "staff");
  return db.transaction(async (tx) => {
    const [review] = await tx.select().from(nameReviews).where(eq(nameReviews.id, reviewId)).for("update");
    if (!review) throw new UserError("That review no longer exists.", "not_found");
    if (review.status !== "pending") throw new UserError("Someone already reviewed this name.", "conflict");
    const target = await lockTarget(tx, actor, review.userId);

    await tx
      .update(nameReviews)
      .set({ status: outcome, reviewedById: actor.id, reviewedAt: new Date() })
      .where(eq(nameReviews.id, review.id));

    let activated = false;
    if (outcome === "approved") {
      const patch: Partial<typeof users.$inferInsert> = { nameStatus: "approved" };
      if (target.status === "pending_verification") {
        const [{ n }] = await tx
          .select({ n: sql<number>`count(*)`.mapWith(Number) })
          .from(verifications)
          .where(eq(verifications.userId, target.id));
        if (n > 0) {
          patch.status = "active";
          patch.activatedAt = target.activatedAt ?? new Date();
          activated = true;
        }
      }
      await tx.update(users).set(patch).where(eq(users.id, target.id));
      await notify(tx, {
        userId: target.id,
        type: "moderation",
        actorId: null,
        data: { action: "name_approved", message: modMessage.nameApproved },
      });
    } else {
      await tx
        .update(users)
        .set({ nameStatus: "rejected", status: target.status === "banned" ? "banned" : "suspended" })
        .where(eq(users.id, target.id));
      await notify(tx, {
        userId: target.id,
        type: "moderation",
        actorId: null,
        data: { action: "name_rejected", message: modMessage.nameRejected },
      });
    }
    await audit(tx, actor.id, outcome === "approved" ? "name.approve" : "name.reject", { type: "user", id: target.id }, {
      reviewId: review.id,
      submittedName: review.submittedName,
      reason: review.reason,
      activated,
    });
    return { activated };
  });
}
