import "server-only";
import { and, asc, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { invites, slotGrants, users, type User } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import { loadActor } from "@/lib/moderation/authz";
import { getSlotSummary } from "@/lib/invites/slots";
import { ASSIGNABLE_ROLES, hasUnlimitedInvites, roleChangeMessage, type AssignableRole } from "@/lib/roles";

export const MEMBERS_PAGE_SIZE = 50;
export const MAX_SLOT_DELTA = 10;
export { ASSIGNABLE_ROLES, type AssignableRole } from "@/lib/roles";

export type MemberFilters = {
  q?: string;
  role?: User["role"];
  status?: User["status"];
  page?: number;
};

export type AdminMemberRow = {
  id: string;
  memberNo: number;
  handle: string;
  legalName: string;
  /** Empty for deleted accounts, whose personal data has been purged. */
  email: string;
  role: User["role"];
  status: User["status"];
  createdAt: Date;
  /** Has connected GitHub, ORCID or a domain: the checkmark shows beside the name. */
  verified: boolean;
  inviter: { handle: string; legalName: string; verified: boolean } | null;
  /** `cap` is null for administrators and outreach members, who have unlimited invitations. */
  slots: { cap: number | null; used: number };
};

const inviter = sql`(select jsonb_build_object('handle', i.handle, 'legalName', i.legal_name, 'verified', exists (select 1 from verifications v where v.user_id = i.id)) from users i where i.id = ${users.invitedById})`;

export async function listMembers(db: DbOrTx, f: MemberFilters): Promise<{ rows: AdminMemberRow[]; total: number; page: number; pages: number }> {
  const conds: SQL[] = [];
  const q = f.q?.trim().replace(/^@/, "").replace(/[%_\\]/g, "\\$&");
  if (q) {
    const like = `%${q}%`;
    const noRaw = /^\d+$/.test(q) ? eq(users.memberNo, Number(q)) : undefined;
    conds.push(or(ilike(users.handle, like), ilike(users.legalName, like), ilike(users.email, like), noRaw)!);
  }
  if (f.role) conds.push(eq(users.role, f.role));
  if (f.status) conds.push(eq(users.status, f.status));
  const where = conds.length ? and(...conds) : undefined;

  const [{ total }] = await db.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(users).where(where);
  const pages = Math.max(1, Math.ceil(total / MEMBERS_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(f.page ?? 1)), pages);

  const rows = await db
    .select({
      id: users.id,
      memberNo: users.memberNo,
      handle: users.handle,
      legalName: users.legalName,
      email: users.email,
      role: users.role,
      status: users.status,
      createdAt: users.createdAt,
      extraSlots: users.extraSlots,
      verified: sql<boolean>`exists (select 1 from verifications v where v.user_id = "users"."id")`,
      inviter: sql<{ handle: string; legalName: string; verified: boolean } | null>`${inviter}`,
      used: sql<number>`(select count(*) from ${invites} v where v.issuer_id = "users"."id" and v.created_at >= coalesce("users"."invite_reset_at", '-infinity'::timestamptz) and (v.status = 'redeemed' or (v.status = 'open' and v.expires_at > now())))`.mapWith(Number),
    })
    .from(users)
    .where(where)
    .orderBy(asc(users.memberNo))
    .limit(MEMBERS_PAGE_SIZE)
    .offset((page - 1) * MEMBERS_PAGE_SIZE);

  return {
    total,
    page,
    pages,
    rows: rows.map(({ extraSlots, used, ...r }) => ({
      ...r,
      ...(r.status === "deleted" ? { legalName: "Former member", email: "", verified: false, inviter: r.inviter } : {}),
      slots: { cap: hasUnlimitedInvites(r.role) ? null : Math.max(0, 10 + extraSlots), used },
    })),
  };
}

/** Administrator only. Moves a member between member, outreach and moderator. Administrators are never changed here. */
export async function setMemberRole(db: Db, actorId: string, targetId: string, role: AssignableRole) {
  const actor = await loadActor(db, actorId, "founder");
  if (!ASSIGNABLE_ROLES.includes(role)) throw new UserError("Choose member, outreach or moderator.", "invalid");
  return db.transaction(async (tx) => {
    const [target] = await tx.select().from(users).where(eq(users.id, targetId)).for("update");
    if (!target) throw new UserError("That member doesn’t exist.", "not_found");
    if (target.id === actor.id) throw new UserError("You can’t change your own role.", "forbidden");
    if (target.role === "founder") throw new UserError("Administrators can’t be changed from the console.", "forbidden");
    if (target.status === "deleted") throw new UserError("This account was deleted. Nothing can be changed.", "invalid");
    if (target.status !== "active" && role !== "member") throw new UserError("Only active members can be moderators or on outreach.", "invalid");
    if (target.role === role) return { changed: false };
    // Leaving outreach starts the invitation count over: what they sent as outreach stays valid but no longer takes a
    // slot, so they get the ordinary 10 from here (an administrator can still raise it with Invite slots).
    const leavingOutreach = hasUnlimitedInvites(target.role) && !hasUnlimitedInvites(role);
    await tx
      .update(users)
      .set({ role, ...(leavingOutreach ? { inviteResetAt: sql`now()` } : {}) })
      .where(eq(users.id, target.id));
    await audit(tx, actor.id, "user.role", { type: "user", id: target.id }, { from: target.role, to: role, ...(leavingOutreach ? { inviteReset: true } : {}) });
    // Tell the member. Like the slot grant, it comes from nobody: the administrator is not named.
    await notify(tx, { userId: target.id, type: "moderation", actorId: null, data: { action: "role_changed", message: roleChangeMessage(target.role, role) } });
    return { changed: true };
  });
}

/**
 * Administrator grants or removes invite slots (slot_grants + users.extra_slots stay in step, in one transaction).
 * The reason is mandatory and audited.
 */
export async function grantSlots(db: Db, actorId: string, targetId: string, delta: number, reasonInput: string) {
  const actor = await loadActor(db, actorId, "founder");
  const reason = reasonInput.trim();
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_SLOT_DELTA) {
    throw new UserError(`Enter a whole number from 1 to ${MAX_SLOT_DELTA}, positive or negative.`, "invalid");
  }
  if (reason.length < 3 || reason.length > 300) throw new UserError("Add a short reason (3 to 300 characters).", "invalid");
  return db.transaction(async (tx) => {
    const [target] = await tx.select().from(users).where(eq(users.id, targetId)).for("update");
    if (!target) throw new UserError("That member doesn’t exist.", "not_found");
    if (target.status === "banned" || target.status === "deleted") throw new UserError("Banned or deleted members can’t receive slots.", "invalid");
    if (hasUnlimitedInvites(target.role)) throw new UserError("Administrators and outreach members already have unlimited invitations.", "invalid");
    await tx.insert(slotGrants).values({ userId: target.id, delta, reason, grantedById: actor.id });
    const [updated] = await tx
      .update(users)
      .set({ extraSlots: sql`${users.extraSlots} + ${delta}` })
      .where(eq(users.id, target.id))
      .returning({ extraSlots: users.extraSlots });
    await audit(tx, actor.id, "slots.grant", { type: "user", id: target.id }, { delta, reason, extraSlots: updated.extraSlots });
    if (delta > 0) {
      await notify(tx, {
        userId: target.id,
        type: "moderation",
        actorId: null,
        data: { action: "slots_granted", message: `You were given ${delta} more invite ${delta === 1 ? "slot" : "slots"}.` },
      });
    }
    return { extraSlots: updated.extraSlots };
  });
}

export type SlotGrantRow = {
  id: string;
  delta: number;
  reason: string;
  createdAt: Date;
  member: { handle: string; legalName: string; verified: boolean } | null;
  grantedBy: { handle: string; legalName: string; verified: boolean } | null;
};

export async function listSlotGrants(db: DbOrTx, limit = 30): Promise<SlotGrantRow[]> {
  const rows = await db
    .select({
      id: slotGrants.id,
      delta: slotGrants.delta,
      reason: slotGrants.reason,
      createdAt: slotGrants.createdAt,
      member: sql<{ handle: string; legalName: string; verified: boolean } | null>`(select jsonb_build_object('handle', u.handle, 'legalName', u.legal_name, 'verified', exists (select 1 from verifications v where v.user_id = u.id)) from users u where u.id = ${slotGrants.userId})`,
      grantedBy: sql<{ handle: string; legalName: string; verified: boolean } | null>`(select jsonb_build_object('handle', u.handle, 'legalName', u.legal_name, 'verified', exists (select 1 from verifications v where v.user_id = u.id)) from users u where u.id = ${slotGrants.grantedById})`,
    })
    .from(slotGrants)
    .orderBy(desc(slotGrants.createdAt))
    .limit(limit);
  return rows;
}

/** Resolve a handle for the slot grant form and show the current slot state. */
export async function lookupForGrant(db: DbOrTx, handleInput: string) {
  const handle = handleInput.trim().replace(/^@/, "").toLowerCase();
  if (!handle) return null;
  const [u] = await db.select().from(users).where(eq(users.handle, handle)).limit(1);
  if (!u) return null;
  const [{ verified }] = await db
    .select({ verified: sql<boolean>`exists (select 1 from verifications v where v.user_id = ${u.id})` })
    .from(users)
    .where(eq(users.id, u.id));
  return { user: u, verified: Boolean(verified), slots: await getSlotSummary(db, u.id) };
}
