import "server-only";
import { desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { invites, users } from "@/lib/db/schema";

export type InviteStatusView = "open" | "redeemed" | "expired" | "revoked";

export type MyInvite = {
  id: string;
  code: string;
  status: InviteStatusView;
  boundEmail: string | null;
  note: string | null;
  createdAt: Date;
  expiresAt: Date;
  redeemedAt: Date | null;
  redeemedBy: { handle: string; legalName: string } | null;
};

/** The member's own invitations, newest first. An open invitation past its expiry reads as expired before the cron flips it. */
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
    })
    .from(invites)
    .leftJoin(users, eq(users.id, invites.redeemedById))
    .where(eq(invites.issuerId, userId))
    .orderBy(desc(invites.createdAt));
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    status: r.status === "open" && r.expiresAt.getTime() <= now.getTime() ? "expired" : r.status,
    boundEmail: r.boundEmail,
    note: r.note,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    redeemedAt: r.redeemedAt,
    redeemedBy: r.redeemerHandle && r.redeemerName ? { handle: r.redeemerHandle, legalName: r.redeemerName } : null,
  }));
}

export type Invitee = {
  id: string;
  handle: string;
  legalName: string;
  memberNo: number;
  joinedAt: Date;
  /** Registered but not yet verified. */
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
      status: users.status,
    })
    .from(users)
    .where(eq(users.invitedById, userId))
    .orderBy(desc(users.createdAt));
  return rows.map((r) => ({
    id: r.id,
    handle: r.handle,
    legalName: r.legalName,
    memberNo: r.memberNo,
    joinedAt: r.activatedAt ?? r.createdAt,
    settingUp: r.status === "pending_verification",
  }));
}
