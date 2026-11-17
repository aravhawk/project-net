import "server-only";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { follows, invites, nameReviews, notificationPrefs, users, type User } from "@/lib/db/schema";
import { isUniqueViolation } from "@/lib/db/errors";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import { INVALID_INVITE_MESSAGE, redeemInvite } from "@/lib/invites/service";
import { checkHandleAvailable, HANDLE_MESSAGES } from "./handles";
import { normalizeHandle, screenName } from "./screening";
import { cleanLegalName, cleanProfileText } from "./validate";

export type RegisterInput = {
  identityId: string;
  email: string;
  inviteId: string;
  legalName: string;
  handle: string;
  bio?: string | null;
  acceptCoc: boolean;
  /** Accepted the Terms of Service and the Privacy Policy. */
  acceptTerms: boolean;
  /** Confirmed they are at least MIN_AGE years old. */
  confirmAge: boolean;
  digestOptIn?: boolean;
};

/** Youngest age at which anyone may join. The Terms of Service and the sign-up form state the same number. */
export const MIN_AGE = 13;

/**
 * Onboarding step 1 (SPEC §9): in one transaction lock the invite, create the member (active at once: verification is
 * optional and only earns the checkmark), mark the invite redeemed, follow the inviter, tell the inviter, queue
 * anything ambiguous for human review, and audit. The users row is the gate to the app; nothing else grants access.
 */
export async function registerMember(db: Db, input: RegisterInput): Promise<User> {
  if (!input.confirmAge) throw new UserError(`You must be at least ${MIN_AGE} years old to join.`, "age_required");
  if (!input.acceptTerms) {
    throw new UserError("Please read and accept the terms of service and privacy policy to continue.", "terms_required");
  }
  if (!input.acceptCoc) throw new UserError("Please read and accept the code of conduct to continue.", "coc_required");
  const legalName = cleanLegalName(input.legalName);
  const bio = cleanProfileText("Bio", input.bio, 280);
  const handle = normalizeHandle(input.handle);
  const email = input.email.trim().toLowerCase();
  const now = new Date();

  try {
    return await db.transaction(async (tx) => {
      const [invite] = await tx.select().from(invites).where(eq(invites.id, input.inviteId)).for("update");
      if (!invite || invite.status !== "open") throw new UserError(INVALID_INVITE_MESSAGE, "invite_invalid");

      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.email, email)))
        .limit(1);
      if (existing) throw new UserError("An account already exists for this email. Sign in instead.", "already_registered");

      const availability = await checkHandleAvailable(tx, handle);
      if (!availability.ok) throw new UserError(HANDLE_MESSAGES[availability.reason], "handle_unavailable");

      const nameFlag = screenName(legalName).review;
      const [user] = await tx
        .insert(users)
        .values({
          identityId: input.identityId,
          email,
          handle,
          legalName,
          bio,
          status: "active",
          activatedAt: now,
          nameStatus: nameFlag ? "pending" : "unchecked",
          invitedById: invite.issuerId,
          inviteId: invite.id,
          cocAcceptedAt: now,
          termsAcceptedAt: now,
          ageConfirmedAt: now,
        })
        .returning();

      await tx.insert(notificationPrefs).values({ userId: user.id, emailDigest: input.digestOptIn ? "daily" : "off" });
      await redeemInvite(tx, { inviteId: invite.id, email, redeemedById: user.id });
      await tx.insert(follows).values({ followerId: user.id, followeeId: invite.issuerId }).onConflictDoNothing();

      if (nameFlag) {
        await tx.insert(nameReviews).values({ userId: user.id, submittedName: legalName, reason: "screening" });
      }
      if (availability.review) {
        await tx.insert(nameReviews).values({ userId: user.id, submittedName: `@${handle}`, reason: "screening" });
      }
      await notify(tx, { userId: invite.issuerId, type: "invitee_joined", actorId: user.id, data: { handle: user.handle } });
      await audit(tx, user.id, "user.register", { type: "user", id: user.id }, { inviteId: invite.id, invitedBy: invite.issuerId });
      return user;
    });
  } catch (err) {
    if (isUniqueViolation(err, "users_handle_unique")) throw new UserError(HANDLE_MESSAGES.unavailable, "handle_unavailable");
    if (isUniqueViolation(err, "users_email_unique") || isUniqueViolation(err, "users_identity_id_unique")) {
      throw new UserError("An account already exists for this email. Sign in instead.", "already_registered");
    }
    throw err;
  }
}
