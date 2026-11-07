import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db";
import { invites, nameReviews, slotGrants, users, verifications, type User } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import { assertCanActOnMember, loadActor } from "./authz";
import { modMessage } from "./messages";

export const REASON_MAX = 500;

function cleanReason(reason: string | null | undefined, required = true): string {
  const r = (reason ?? "").trim();
  if (required && r.length < 3) throw new UserError("Add a short reason. It is kept in the audit log.", "invalid");
  if (r.length > REASON_MAX) throw new UserError(`Keep the reason under ${REASON_MAX} characters.`, "invalid");
  return r;
}

/** Row-lock the target member and enforce who may act on whom. */
async function lockTarget(tx: Tx, actor: User, targetId: string): Promise<User> {
  const [target] = await tx.select().from(users).where(eq(users.id, targetId)).for("update");
  if (!target) throw new UserError("That member doesn't exist.", "not_found");
  assertCanActOnMember(actor, target);
  return target;
}

/** Send a formal warning (an in-app notification) and record it. */
export async function warnMember(db: Db, actorId: string, targetId: string, reasonInput: string) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(reasonInput);
  await db.transaction(async (tx) => {
    const target = await lockTarget(tx, actor, targetId);
    if (target.status === "banned") throw new UserError("This member is already banned.", "invalid");
    await notify(tx, {
      userId: target.id,
      type: "moderation",
      actorId: null,
      data: { action: "warning", reason, message: modMessage.warning(reason) },
    });
    await audit(tx, actor.id, "user.warn", { type: "user", id: target.id }, { reason });
  });
}

export async function suspendMember(db: Db, actorId: string, targetId: string, reasonInput: string) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(reasonInput);
  await db.transaction(async (tx) => {
    const target = await lockTarget(tx, actor, targetId);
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
  });
}

/** Back to active when the member had been activated before, otherwise back to pending verification. */
export async function unsuspendMember(db: Db, actorId: string, targetId: string, reasonInput?: string) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(reasonInput, false);
  await db.transaction(async (tx) => {
    const target = await lockTarget(tx, actor, targetId);
    if (target.status !== "suspended") throw new UserError("This member isn't suspended.", "invalid");
    const next = target.activatedAt ? "active" : "pending_verification";
    await tx.update(users).set({ status: next }).where(eq(users.id, target.id));
    await notify(tx, {
      userId: target.id,
      type: "moderation",
      actorId: null,
      data: { action: "unsuspended", message: modMessage.unsuspended },
    });
    await audit(tx, actor.id, "user.unsuspend", { type: "user", id: target.id }, { reason, to: next });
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
 * audited. Bans are not reversible from the console (a founder uses the CLI).
 */
export async function banMember(db: Db, actorId: string, targetId: string, opts: BanOptions) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = cleanReason(opts.reason);
  return db.transaction(async (tx) => {
    const target = await lockTarget(tx, actor, targetId);
    if (target.status === "banned") throw new UserError("This member is already banned.", "invalid");

    await tx.update(users).set({ status: "banned" }).where(eq(users.id, target.id));
    const revoked = await tx
      .update(invites)
      .set({ status: "revoked", reservedEmail: null, reservedAt: null })
      .where(and(eq(invites.issuerId, target.id), eq(invites.status, "open")))
      .returning({ id: invites.id });

    let penalized = false;
    if (target.invitedById) {
      const [inviter] = await tx.select().from(users).where(eq(users.id, target.invitedById)).for("update");
      if (inviter) {
        // Founders are never changed through the console, so no slot is taken from them.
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
        await notify(tx, {
          userId: inviter.id,
          type: "moderation",
          actorId: null,
          data: {
            action: penalized ? "invitee_banned_penalty" : "invitee_banned",
            message: penalized ? modMessage.inviteePenalty(target.legalName) : modMessage.inviteeRemoved(target.legalName),
          },
        });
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
