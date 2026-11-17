import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { appeals, auditLog, users, type Appeal } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { loadActor } from "./authz";
import { lockTarget, reinstateInTx } from "./members";
import { loadStaffRefs, type StaffRef } from "./queries";
import type { Role } from "@/lib/roles";

export const APPEAL_MIN = 10;
export const APPEAL_MAX = 2000;
export const APPEAL_RESPONSE_MAX = 1000;
/** Three appeals a week is plenty: one pending at a time, and a day of quiet after each rejection. */
const APPEALS_PER_WEEK = 3;
const REJECTION_COOLDOWN_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * 24 * 3600 * 1000;

// ---------------------------------------------------------------- what happened to the account

export type AccountNotice = {
  kind: "suspended" | "banned" | "name_rejected" | "unknown";
  at: Date | null;
  /** Suspension reasons are written for the member and shown to them. Ban reasons and name rejections are not. */
  reason: string | null;
};

const NOTICE_ACTIONS = ["user.suspend", "user.ban", "name.reject"];

type NoticeRow = { targetId: string | null; action: string; meta: Record<string, unknown>; createdAt: Date };

function pickNotice(rows: NoticeRow[], status: string, audience: "member" | "staff"): AccountNotice {
  const wanted = status === "banned" ? ["user.ban"] : ["user.suspend", "name.reject"];
  const row = rows.find((r) => wanted.includes(r.action));
  if (!row) return { kind: status === "banned" ? "banned" : "unknown", at: null, reason: null };
  const raw = typeof row.meta.reason === "string" ? row.meta.reason : null;
  if (row.action === "user.ban") return { kind: "banned", at: row.createdAt, reason: audience === "staff" ? raw : null };
  if (row.action === "name.reject") return { kind: "name_rejected", at: row.createdAt, reason: null };
  return { kind: "suspended", at: row.createdAt, reason: raw };
}

async function noticeRows(db: DbOrTx, userIds: string[]): Promise<NoticeRow[]> {
  if (userIds.length === 0) return [];
  return db
    .select({ targetId: auditLog.targetId, action: auditLog.action, meta: auditLog.meta, createdAt: auditLog.createdAt })
    .from(auditLog)
    .where(and(eq(auditLog.targetType, "user"), inArray(auditLog.targetId, userIds), inArray(auditLog.action, NOTICE_ACTIONS)))
    .orderBy(desc(auditLog.createdAt));
}

// ---------------------------------------------------------------- appeal rules

type AppealTiming = Pick<Appeal, "status" | "createdAt" | "reviewedAt">;

/** Why this member can't send an appeal right now, or null. Used for the form and again inside the submit transaction. */
export function appealBlock(history: AppealTiming[], now = new Date()): { code: "conflict" | "rate_limited"; message: string } | null {
  if (history.some((a) => a.status === "pending")) {
    return { code: "conflict", message: "Your appeal is with the moderators. You will see their answer here." };
  }
  const lastRejection = history
    .filter((a) => a.status === "rejected" && a.reviewedAt)
    .reduce<number>((latest, a) => Math.max(latest, a.reviewedAt!.getTime()), 0);
  if (lastRejection && now.getTime() - lastRejection < REJECTION_COOLDOWN_MS) {
    return { code: "rate_limited", message: "Please wait a day after a decision before appealing again." };
  }
  if (history.filter((a) => now.getTime() - a.createdAt.getTime() < WEEK_MS).length >= APPEALS_PER_WEEK) {
    return { code: "rate_limited", message: "You have reached the limit for appeals this week." };
  }
  return null;
}

export type AppealView = {
  id: string;
  body: string;
  status: Appeal["status"];
  response: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
};

/** Everything the suspended page needs: what happened, the member's appeals, and whether another can be sent. */
export async function getAccountStanding(db: DbOrTx, user: { id: string; status: string }) {
  const [rows, history] = await Promise.all([
    noticeRows(db, [user.id]),
    db.select().from(appeals).where(eq(appeals.userId, user.id)).orderBy(desc(appeals.createdAt)).limit(20),
  ]);
  const block = appealBlock(history);
  const eligible = user.status === "suspended" || user.status === "banned";
  return {
    notice: pickNotice(rows, user.status, "member"),
    appeals: history.map<AppealView>((a) => ({
      id: a.id,
      body: a.body,
      status: a.status,
      response: a.response,
      createdAt: a.createdAt,
      reviewedAt: a.reviewedAt,
    })),
    canAppeal: eligible && !block,
    blocked: eligible ? (block?.message ?? null) : null,
  };
}

// ---------------------------------------------------------------- member side

/** A suspended or banned member asks staff to look again. One pending appeal at a time, rate limited. */
export async function submitAppeal(db: Db, userId: string, bodyInput: string): Promise<{ id: string }> {
  const body = (bodyInput ?? "").replace(/\r\n/g, "\n").trim();
  if (body.length < APPEAL_MIN) throw new UserError("Tell us a little more, at least a sentence.", "invalid");
  if (body.length > APPEAL_MAX) throw new UserError(`Keep your appeal under ${APPEAL_MAX.toLocaleString("en")} characters.`, "invalid");

  return db.transaction(async (tx) => {
    // Locking the member row serializes concurrent submissions, so "one pending" can't be raced past.
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user || (user.status !== "suspended" && user.status !== "banned")) {
      throw new UserError("Only a suspended or removed account can send an appeal.", "forbidden");
    }
    const history = await tx.select().from(appeals).where(eq(appeals.userId, user.id)).orderBy(desc(appeals.createdAt)).limit(20);
    const block = appealBlock(history);
    if (block) throw new UserError(block.message, block.code);

    const [row] = await tx.insert(appeals).values({ userId: user.id, body }).returning({ id: appeals.id });
    await audit(tx, user.id, "appeal.submit", { type: "user", id: user.id }, { appealId: row.id, status: user.status });
    return row;
  });
}

// ---------------------------------------------------------------- staff side

export type StaffAppeal = {
  id: string;
  body: string;
  status: Appeal["status"];
  response: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
  reviewer: StaffRef | null;
  member: StaffRef | null;
  memberStatus: string;
  memberRole: Role;
  /** What happened to the account, with the real reason (staff only). */
  notice: AccountNotice;
  /** Earlier appeals from the same member. */
  earlier: number;
};

/** Pending appeals oldest first, then the most recent decisions. */
export async function listAppeals(db: DbOrTx): Promise<{ pending: StaffAppeal[]; decided: StaffAppeal[] }> {
  const [pending, decided] = await Promise.all([
    db.select().from(appeals).where(eq(appeals.status, "pending")).orderBy(appeals.createdAt).limit(200),
    db.select().from(appeals).where(sql`${appeals.status} <> 'pending'`).orderBy(desc(appeals.reviewedAt)).limit(15),
  ]);
  const all = [...pending, ...decided];
  if (all.length === 0) return { pending: [], decided: [] };

  const memberIds = [...new Set(all.map((a) => a.userId))];
  const [refs, memberRows, notices, counts] = await Promise.all([
    loadStaffRefs(db, [...memberIds, ...all.map((a) => a.reviewedById ?? "")]),
    db.select({ id: users.id, status: users.status, role: users.role }).from(users).where(inArray(users.id, memberIds)),
    noticeRows(db, memberIds),
    db
      .select({ userId: appeals.userId, n: sql<number>`count(*)`.mapWith(Number) })
      .from(appeals)
      .where(inArray(appeals.userId, memberIds))
      .groupBy(appeals.userId),
  ]);
  const members = new Map(memberRows.map((m) => [m.id, m]));
  const total = new Map(counts.map((c) => [c.userId, c.n]));

  const shape = (a: Appeal): StaffAppeal => {
    const m = members.get(a.userId);
    const status = m?.status ?? "suspended";
    return {
      id: a.id,
      body: a.body,
      status: a.status,
      response: a.response,
      createdAt: a.createdAt,
      reviewedAt: a.reviewedAt,
      reviewer: a.reviewedById ? (refs.get(a.reviewedById) ?? null) : null,
      member: refs.get(a.userId) ?? null,
      memberStatus: status,
      memberRole: m?.role ?? "member",
      notice: pickNotice(
        notices.filter((n) => n.targetId === a.userId),
        status,
        "staff",
      ),
      earlier: Math.max(0, (total.get(a.userId) ?? 1) - 1),
    };
  };
  return { pending: pending.map(shape), decided: decided.map(shape) };
}

/**
 * Decide an appeal. Approve reinstates the member (a ban can only be lifted by an administrator, so appeals from banned
 * members are decided by administrators) with an optional note to them. Reject needs a response, which the member reads on
 * the suspended page. Both are audited.
 */
export async function resolveAppeal(
  db: Db,
  actorId: string,
  appealId: string,
  outcome: "approved" | "rejected",
  responseInput?: string | null,
) {
  const actor = await loadActor(db, actorId, "staff");
  const response = (responseInput ?? "").trim();
  if (response.length > APPEAL_RESPONSE_MAX) throw new UserError(`Keep the response under ${APPEAL_RESPONSE_MAX.toLocaleString("en")} characters.`, "invalid");
  if (outcome === "rejected" && response.length < 3) throw new UserError("Write a short response. The member will read it.", "invalid");

  return db.transaction(async (tx) => {
    const [appeal] = await tx.select().from(appeals).where(eq(appeals.id, appealId)).for("update");
    if (!appeal) throw new UserError("That appeal no longer exists.", "not_found");
    if (appeal.status !== "pending") throw new UserError("Someone already decided this appeal.", "conflict");

    const target = await lockTarget(tx, actor, appeal.userId);
    if (target.status === "banned" && actor.role !== "founder") {
      throw new UserError("Only an administrator decides appeals from banned members.", "forbidden");
    }

    if (outcome === "approved") {
      await reinstateInTx(tx, actor, target, { reason: response || "Appeal approved", appeal: { id: appeal.id, response: response || null } });
    } else {
      await tx
        .update(appeals)
        .set({ status: "rejected", response, reviewedById: actor.id, reviewedAt: new Date() })
        .where(eq(appeals.id, appeal.id));
    }
    await audit(tx, actor.id, outcome === "approved" ? "appeal.approve" : "appeal.reject", { type: "user", id: target.id }, {
      appealId: appeal.id,
      reason: response || null,
      memberStatus: target.status,
    });
    return { status: outcome };
  });
}
