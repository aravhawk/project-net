import "server-only";
import { and, desc, eq, gt, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { invites, users, verifications } from "@/lib/db/schema";

/** Only live invitations exist: cancelled and expired ones are deleted, so a member only ever sees these two. */
export type InviteStatusView = "open" | "redeemed";

export type MyInvite = {
  id: string;
  code: string;
  status: InviteStatusView;
  boundEmail: string | null;
  note: string | null;
  createdAt: Date;
  expiresAt: Date;
  redeemedAt: Date | null;
  redeemedBy: { handle: string; legalName: string; verified: boolean } | null;
};

/**
 * The member's own invitations, newest first: waiting (open, not yet expired) and accepted. An open invitation past
 * its expiry is hidden at once (the cron deletes it shortly after), so it never shows up as a leftover.
 */
export async function listMyInvites(db: DbOrTx, userId: string, now = new Date()): Promise<MyInvite[]> {
  const rows = await db
    .select({
      id: invites.id,
      code: invites.code,
      status: invites.status,
      boundEmail: invites.boundEmail,
      note: invites.note,
      createdAt: invites.createdAt,
      expiresAt: invites.expiresAt,
      redeemedAt: invites.redeemedAt,
      redeemerHandle: users.handle,
      redeemerName: users.legalName,
      redeemerVerified: sql<boolean>`exists (select 1 from verifications v where v.user_id = "users"."id")`,
    })
    .from(invites)
    .leftJoin(users, eq(users.id, invites.redeemedById))
    .where(
      and(
        eq(invites.issuerId, userId),
        or(eq(invites.status, "redeemed"), and(eq(invites.status, "open"), gt(invites.expiresAt, sql`${now.toISOString()}::timestamptz`))),
      ),
    )
    .orderBy(desc(invites.createdAt));
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    status: r.status === "redeemed" ? "redeemed" : "open",
    boundEmail: r.boundEmail,
    note: r.note,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    redeemedAt: r.redeemedAt,
    redeemedBy: r.redeemerHandle && r.redeemerName ? { handle: r.redeemerHandle, legalName: r.redeemerName, verified: Boolean(r.redeemerVerified) } : null,
  }));
}

export type Invitee = {
  id: string;
  handle: string;
  legalName: string;
  memberNo: number;
  verified: boolean;
  joinedAt: Date;
  /** Registered but has not finished setting up (onboarding). */
  settingUp: boolean;
};

/** Members who joined through this member's invitations (direct invitees only). */
export async function listInvitees(db: DbOrTx, userId: string): Promise<Invitee[]> {
  const rows = await db
    .select({
      id: users.id,
      handle: users.handle,
      legalName: users.legalName,
      memberNo: users.memberNo,
      createdAt: users.createdAt,
      activatedAt: users.activatedAt,
      onboardedAt: users.onboardedAt,
      // "users"."id" is spelled out: in a single-table select Drizzle drops the table prefix, which would point at v.id.
      verified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = "users"."id")`,
    })
    .from(users)
    .where(eq(users.invitedById, userId))
    .orderBy(desc(users.createdAt));
  return rows.map((r) => ({
    id: r.id,
    handle: r.handle,
    legalName: r.legalName,
    memberNo: r.memberNo,
    verified: Boolean(r.verified),
    joinedAt: r.activatedAt ?? r.createdAt,
    settingUp: r.onboardedAt === null,
  }));
}
