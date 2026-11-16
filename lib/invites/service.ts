import "server-only";
import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db, DbOrTx } from "@/lib/db";
import { auditLog, invites, users, type Invite } from "@/lib/db/schema";
import { INVITE_DAILY_LIMIT, INVITE_TTL_DAYS_BOUND, INVITE_TTL_DAYS_OPEN } from "@/lib/env";
import { isInviteCapExceeded } from "@/lib/db/errors";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { getSlotSummary, hasUnlimitedInvites } from "./slots";

/**
 * Invitation lifecycle (SPEC §3, §3.2, §7.3).
 *
 * Slot cap is race-free: issuing locks the issuer's users row (SELECT ... FOR UPDATE), and the
 * invites BEFORE INSERT trigger re-checks the cap under the same lock as a backstop.
 * Anything a stranger can reach (lookup, reserve) answers with one uniform "not valid" error.
 */

// ---------------------------------------------------------------- codes
/** Crockford base32 (no I, L, O, U). 256 is divisible by 32 so `byte & 31` is unbiased. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const INVITE_CODE_RE = /^PN-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

export function generateInviteCode(): string {
  const chars = Array.from(randomBytes(8), (b) => ALPHABET[b & 31]);
  return `PN-${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/** Accepts "pn-7k2m-qx9d", "7K2MQX9D", "PN 7K2M QX9D", Crockford look-alikes (O, I, L). Returns canonical form or null. */
export function normalizeInviteCode(input: string): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  let s = input.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (s.length === 10 && s.startsWith("PN")) s = s.slice(2);
  if (s.length !== 8) return null;
  s = s.replace(/O/g, "0").replace(/[IL]/g, "1");
  if (![...s].every((c) => ALPHABET.includes(c))) return null;
  return `PN-${s.slice(0, 4)}-${s.slice(4)}`;
}

export const INVALID_INVITE_MESSAGE = "This invitation isn’t valid. It may have expired or already been used.";
const invalid = () => new UserError(INVALID_INVITE_MESSAGE, "invite_invalid");

// ---------------------------------------------------------------- issue
const emailSchema = z.email().max(254);

export function normalizeEmail(input: string): string | null {
  const parsed = emailSchema.safeParse(input.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

export type IssueInput = { email?: string | null; note?: string | null };

export async function issueInvite(db: Db, issuerId: string, input: IssueInput = {}): Promise<Invite> {
  const rawEmail = input.email?.trim();
  const email = rawEmail ? normalizeEmail(rawEmail) : null;
  if (rawEmail && !email) throw new UserError("Enter a valid email address, or leave it blank for a shareable link.", "invalid_email");
  const note = input.note?.trim() ? input.note.trim().slice(0, 200) : null;

  try {
    return await db.transaction(async (tx) => {
      // Serialize every issuance for this member.
      const [issuer] = await tx.select().from(users).where(eq(users.id, issuerId)).for("update");
      if (!issuer || issuer.status !== "active" || issuer.deletionRequestedAt) {
        throw new UserError("Only verified members can send invitations.", "not_active");
      }
      if (email && email === issuer.email) throw new UserError("That is your own email address.", "invalid_email");

      // Founders invite without limits: no daily limit and no slot cap.
      if (!hasUnlimitedInvites(issuer.role)) {
        // Counted from the audit log, not the invites table: cancelled and expired invitations are deleted, but
        // issuing and cancelling in a loop must not get around the daily limit (each issue is also an email).
        const [{ issued }] = await tx
          .select({ issued: sql<number>`count(*)`.mapWith(Number) })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.actorId, issuerId),
              eq(auditLog.action, "invite.issue"),
              gt(auditLog.createdAt, sql`now() - interval '24 hours'`),
            ),
          );
        if (issued >= INVITE_DAILY_LIMIT) {
          throw new UserError(
            `You can issue ${INVITE_DAILY_LIMIT} invitations in 24 hours. Try again later.`,
            "rate_limited",
          );
        }

        const slots = await getSlotSummary(tx, issuerId);
        if (slots.available <= 0) throw new UserError("You have no invitations left.", "no_slots");
      }

      const days = email ? INVITE_TTL_DAYS_BOUND : INVITE_TTL_DAYS_OPEN;
      const expiresAt = new Date(Date.now() + days * 86_400_000);

      let created: Invite | undefined;
      for (let attempt = 0; attempt < 6 && !created; attempt++) {
        [created] = await tx
          .insert(invites)
          .values({ code: generateInviteCode(), issuerId, boundEmail: email, note, expiresAt })
          .onConflictDoNothing({ target: invites.code })
          .returning();
      }
      if (!created) throw new Error("Could not allocate an invite code");

      await audit(tx, issuerId, "invite.issue", { type: "invite", id: created.id }, { bound: Boolean(email) });
      return created;
    });
  } catch (err) {
    if (isInviteCapExceeded(err)) throw new UserError("You have no invitations left.", "no_slots");
    throw err;
  }
}

// ---------------------------------------------------------------- revoke / expire
export async function revokeInvite(
  db: Db,
  actor: { id: string; role: "member" | "moderator" | "founder" },
  inviteId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [invite] = await tx.select().from(invites).where(eq(invites.id, inviteId)).for("update");
    const staff = actor.role !== "member";
    if (!invite || (invite.issuerId !== actor.id && !staff)) throw new UserError("Invitation not found.", "not_found");
    if (invite.status === "redeemed") throw new UserError("This invitation has already been accepted.", "already_redeemed");
    // A cancelled invitation is deleted outright (code, email and note included): nothing about it is kept.
    await tx.delete(invites).where(eq(invites.id, inviteId));
    await audit(tx, actor.id, "invite.revoke", { type: "invite", id: inviteId });
  });
}

/** Cron: delete open invites past their expiry (their slot was already free via expires_at). Nothing is kept. */
export async function expireInvites(db: DbOrTx): Promise<number> {
  const rows = await db
    .delete(invites)
    .where(and(eq(invites.status, "open"), lte(invites.expiresAt, sql`now()`)))
    .returning({ id: invites.id });
  return rows.length;
}

// ---------------------------------------------------------------- public lookup + reservation
export type JoinInvite = {
  id: string;
  code: string;
  boundEmail: string | null;
  expiresAt: Date;
  issuer: { id: string; legalName: string; handle: string; memberNo: number };
};

/** Valid = open, unexpired, issuer still an active member. Anything else is indistinguishable to the caller. */
export async function lookupInviteForJoin(db: DbOrTx, rawCode: string): Promise<JoinInvite | null> {
  const code = normalizeInviteCode(rawCode);
  if (!code) return null;
  const [row] = await db
    .select({
      id: invites.id,
      code: invites.code,
      boundEmail: invites.boundEmail,
      expiresAt: invites.expiresAt,
      issuerId: users.id,
      legalName: users.legalName,
      handle: users.handle,
      memberNo: users.memberNo,
    })
    .from(invites)
    .innerJoin(users, eq(users.id, invites.issuerId))
    .where(
      and(eq(invites.code, code), eq(invites.status, "open"), gt(invites.expiresAt, sql`now()`), eq(users.status, "active")),
    )
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    boundEmail: row.boundEmail,
    expiresAt: row.expiresAt,
    issuer: { id: row.issuerId, legalName: row.legalName, handle: row.handle, memberNo: row.memberNo },
  };
}

/**
 * Bind an email to the invite before the auth handoff (Clerk ticket or dev identity).
 * Bound invites only accept their email. Last reservation wins; redemption re-checks the email.
 */
export async function reserveInvite(db: Db, rawCode: string, rawEmail: string): Promise<JoinInvite> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new UserError("Enter a valid email address.", "invalid_email");
  const code = normalizeInviteCode(rawCode);
  if (!code) throw invalid();

  return db.transaction(async (tx) => {
    const [invite] = await tx.select().from(invites).where(eq(invites.code, code)).for("update");
    if (!invite || invite.status !== "open" || invite.expiresAt.getTime() <= Date.now()) throw invalid();
    const [issuer] = await tx.select().from(users).where(eq(users.id, invite.issuerId));
    if (!issuer || issuer.status !== "active") throw invalid();

    if (invite.boundEmail && invite.boundEmail !== email) {
      throw new UserError("This invitation was sent to a different email address.", "email_mismatch");
    }
    // Do not confirm whether an account exists for this email.
    const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing) {
      throw new UserError(
        "That email can’t be used with this invitation. If you already have an account, sign in instead.",
        "email_unavailable",
      );
    }

    await tx.update(invites).set({ reservedEmail: email, reservedAt: new Date() }).where(eq(invites.id, invite.id));
    return {
      id: invite.id,
      code: invite.code,
      boundEmail: invite.boundEmail,
      expiresAt: invite.expiresAt,
      issuer: { id: issuer.id, legalName: issuer.legalName, handle: issuer.handle, memberNo: issuer.memberNo },
    };
  });
}

// ---------------------------------------------------------------- redeem
/** Open, unexpired reserved invite for an authenticated email, if one exists (onboarding step 1). */
export async function findReservedInvite(
  db: DbOrTx,
  opts: { email: string; code?: string | null },
): Promise<JoinInvite | null> {
  const email = opts.email.toLowerCase();
  const code = opts.code ? normalizeInviteCode(opts.code) : null;
  const rows = await db
    .select({
      id: invites.id,
      code: invites.code,
      boundEmail: invites.boundEmail,
      reservedEmail: invites.reservedEmail,
      expiresAt: invites.expiresAt,
      issuerId: users.id,
      legalName: users.legalName,
      handle: users.handle,
      memberNo: users.memberNo,
    })
    .from(invites)
    .innerJoin(users, eq(users.id, invites.issuerId))
    .where(
      and(
        eq(invites.status, "open"),
        gt(invites.expiresAt, sql`now()`),
        eq(users.status, "active"),
        code ? eq(invites.code, code) : eq(invites.reservedEmail, email),
      ),
    )
    .orderBy(desc(invites.reservedAt))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  // The authenticated email must be the one this invitation was reserved for (or bound to).
  if (row.reservedEmail !== email) return null;
  if (row.boundEmail && row.boundEmail !== email) return null;
  return {
    id: row.id,
    code: row.code,
    boundEmail: row.boundEmail,
    expiresAt: row.expiresAt,
    issuer: { id: row.issuerId, legalName: row.legalName, handle: row.handle, memberNo: row.memberNo },
  };
}

/**
 * Mark an invite redeemed. Call inside the registration transaction. Single-use: locks the invite row and
 * requires open + unexpired + issuer active + email match, then flips it exactly once.
 */
export async function redeemInvite(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  args: { inviteId: string; email: string; redeemedById: string },
): Promise<Invite> {
  const email = args.email.toLowerCase();
  const [invite] = await tx.select().from(invites).where(eq(invites.id, args.inviteId)).for("update");
  if (!invite || invite.status !== "open" || invite.expiresAt.getTime() <= Date.now()) throw invalid();
  if (invite.reservedEmail !== email || (invite.boundEmail && invite.boundEmail !== email)) throw invalid();
  const [issuer] = await tx.select({ status: users.status }).from(users).where(eq(users.id, invite.issuerId));
  if (!issuer || issuer.status !== "active") throw invalid();
  const [updated] = await tx
    .update(invites)
    .set({ status: "redeemed", redeemedById: args.redeemedById, redeemedAt: new Date() })
    .where(and(eq(invites.id, invite.id), eq(invites.status, "open")))
    .returning();
  if (!updated) throw invalid();
  return updated;
}
