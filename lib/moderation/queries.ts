import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { auditLog, comments, entries, flags, invites, nameReviews, uploads, users, verifications } from "@/lib/db/schema";
import { excerpt } from "@/lib/format";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";

export type FlagGroup = {
  key: string;
  targetType: "entry" | "comment";
  targetId: string;
  entryId: string;
  /** Title for entries, null for comments. */
  title: string | null;
  kind: string | null;
  preview: string;
  author: MemberRef | null;
  authorRole: "member" | "moderator" | "founder";
  hidden: boolean;
  deleted: boolean;
  weight: number;
  firstFlaggedAt: Date;
  flags: { id: string; reason: string; detail: string | null; weight: number; flagger: MemberRef | null; createdAt: Date }[];
};

/** Open flags grouped per target, heaviest and oldest first. */
export async function listFlagGroups(db: DbOrTx): Promise<FlagGroup[]> {
  const open = await db
    .select()
    .from(flags)
    .where(isNull(flags.resolvedAt))
    .orderBy(asc(flags.createdAt))
    .limit(500);
  if (open.length === 0) return [];

  const entryIds = [...new Set(open.filter((f) => f.targetType === "entry").map((f) => f.targetId))];
  const commentIds = [...new Set(open.filter((f) => f.targetType === "comment").map((f) => f.targetId))];
  const [entryRows, commentRows] = await Promise.all([
    entryIds.length
      ? db
          .select({
            id: entries.id,
            kind: entries.kind,
            title: entries.title,
            summary: entries.summary,
            bodyMd: entries.bodyMd,
            authorId: entries.authorId,
            hiddenAt: entries.hiddenAt,
            deletedAt: entries.deletedAt,
          })
          .from(entries)
          .where(inArray(entries.id, entryIds))
      : [],
    commentIds.length
      ? db
          .select({
            id: comments.id,
            entryId: comments.entryId,
            bodyMd: comments.bodyMd,
            authorId: comments.authorId,
            hiddenAt: comments.hiddenAt,
            deletedAt: comments.deletedAt,
          })
          .from(comments)
          .where(inArray(comments.id, commentIds))
      : [],
  ]);

  const authorIds = [...entryRows.map((e) => e.authorId), ...commentRows.map((c) => c.authorId)];
  const flaggerIds = open.map((f) => f.userId);
  const [refs, roleRows] = await Promise.all([
    loadMemberRefs(db, [...authorIds, ...flaggerIds]),
    authorIds.length ? db.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, authorIds)) : [],
  ]);
  const roles = new Map(roleRows.map((r) => [r.id, r.role]));
  const entryMap = new Map(entryRows.map((e) => [e.id, e]));
  const commentMap = new Map(commentRows.map((c) => [c.id, c]));

  const groups = new Map<string, FlagGroup>();
  for (const f of open) {
    const key = `${f.targetType}:${f.targetId}`;
    let g = groups.get(key);
    if (!g) {
      const e = f.targetType === "entry" ? entryMap.get(f.targetId) : undefined;
      const c = f.targetType === "comment" ? commentMap.get(f.targetId) : undefined;
      const src = e ?? c;
      if (!src) continue; // target purged; nothing to review
      g = {
        key,
        targetType: f.targetType,
        targetId: f.targetId,
        entryId: e ? e.id : c!.entryId,
        title: e?.title ?? null,
        kind: e?.kind ?? null,
        preview: excerpt(e ? (e.summary || e.bodyMd) : c!.bodyMd, 420),
        author: refs.get(src.authorId) ?? null,
        authorRole: roles.get(src.authorId) ?? "member",
        hidden: src.hiddenAt !== null,
        deleted: src.deletedAt !== null,
        weight: 0,
        firstFlaggedAt: f.createdAt,
        flags: [],
      };
      groups.set(key, g);
    }
    g.weight += f.weight;
    g.flags.push({
      id: f.id,
      reason: f.reason,
      detail: f.detail,
      weight: f.weight,
      flagger: refs.get(f.userId) ?? null,
      createdAt: f.createdAt,
    });
  }
  return [...groups.values()].sort((a, b) => Number(b.hidden) - Number(a.hidden) || b.weight - a.weight || a.firstFlaggedAt.getTime() - b.firstFlaggedAt.getTime());
}

export type HeldUpload = {
  id: string;
  purpose: "avatar" | "cover" | "inline";
  owner: MemberRef | null;
  createdAt: Date;
  width: number | null;
  height: number | null;
  /** Human-readable reasons the scan held this image. */
  reasons: string[];
};

export async function listHeldUploads(db: DbOrTx): Promise<HeldUpload[]> {
  const rows = await db.select().from(uploads).where(eq(uploads.status, "held")).orderBy(asc(uploads.createdAt)).limit(200);
  const refs = await loadMemberRefs(db, rows.map((r) => r.ownerId));
  return rows.map((r) => {
    const scores = (r.scores ?? {}) as { reasons?: { category: string; score: number }[]; held?: string; error?: string };
    const reasons = scores.reasons?.length
      ? scores.reasons.map((x) => `${x.category} ${x.score.toFixed(2)}`)
      : scores.held === "no_provider_configured"
        ? ["no scanner configured"]
        : scores.error
          ? ["scan unavailable"]
          : ["flagged by scanner"];
    return { id: r.id, purpose: r.purpose, owner: refs.get(r.ownerId) ?? null, createdAt: r.createdAt, width: r.width, height: r.height, reasons };
  });
}

export type PendingNameReview = {
  id: string;
  reason: string;
  submittedName: string;
  providerNames: string[];
  createdAt: Date;
  member: MemberRef | null;
  status: string;
  verifications: { provider: string; handle: string | null; providerName: string | null; profileUrl: string | null }[];
};

export async function listNameReviews(db: DbOrTx): Promise<PendingNameReview[]> {
  const rows = await db.select().from(nameReviews).where(eq(nameReviews.status, "pending")).orderBy(asc(nameReviews.createdAt)).limit(200);
  if (rows.length === 0) return [];
  const userIds = rows.map((r) => r.userId);
  const [refs, vers, statuses] = await Promise.all([
    loadMemberRefs(db, userIds),
    db
      .select({
        userId: verifications.userId,
        provider: verifications.provider,
        handle: verifications.handle,
        providerName: verifications.providerName,
        profileUrl: verifications.profileUrl,
      })
      .from(verifications)
      .where(inArray(verifications.userId, userIds)),
    db.select({ id: users.id, status: users.status }).from(users).where(inArray(users.id, userIds)),
  ]);
  const status = new Map(statuses.map((s) => [s.id, s.status]));
  return rows.map((r) => ({
    id: r.id,
    reason: r.reason,
    submittedName: r.submittedName,
    providerNames: r.providerNames,
    createdAt: r.createdAt,
    member: refs.get(r.userId) ?? null,
    status: status.get(r.userId) ?? "active",
    verifications: vers.filter((v) => v.userId === r.userId),
  }));
}

export async function modCounts(db: DbOrTx) {
  const [[f], [u], [n]] = await Promise.all([
    db
      .select({ n: sql<number>`count(distinct (${flags.targetType}, ${flags.targetId}))`.mapWith(Number) })
      .from(flags)
      .where(isNull(flags.resolvedAt)),
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(uploads).where(eq(uploads.status, "held")),
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(nameReviews).where(eq(nameReviews.status, "pending")),
  ]);
  return { flags: f.n, images: u.n, names: n.n };
}

export type MemberDossier = {
  user: typeof users.$inferSelect;
  self: MemberRef;
  inviter: MemberRef | null;
  /** Needed to know whether an abuse ban can take a slot from the inviter (never from a founder). */
  inviterRole: "member" | "moderator" | "founder" | null;
  invitees: MemberRef[];
  verifications: { provider: string; handle: string | null; providerName: string | null }[];
  openInvites: number;
  openFlagsAgainst: number;
  upheldAgainst: number;
  history: { id: string; action: string; actor: MemberRef | null; createdAt: Date; reason: string | null }[];
};

const MEMBER_ACTIONS = ["user.warn", "user.suspend", "user.unsuspend", "user.ban", "user.role", "name.approve", "name.reject", "slots.grant"];

/** Everything a moderator needs to decide on one member. Null if no such handle. */
export async function getMemberDossier(db: DbOrTx, handle: string): Promise<MemberDossier | null> {
  const [user] = await db.select().from(users).where(eq(users.handle, handle.toLowerCase())).limit(1);
  if (!user) return null;

  const [inviteeRows, vers, [open], history, flagRes, inviterRows] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.invitedById, user.id)).orderBy(asc(users.memberNo)).limit(100),
    db
      .select({ provider: verifications.provider, handle: verifications.handle, providerName: verifications.providerName })
      .from(verifications)
      .where(eq(verifications.userId, user.id)),
    db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(invites)
      .where(and(eq(invites.issuerId, user.id), eq(invites.status, "open"))),
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.targetType, "user"), eq(auditLog.targetId, user.id), inArray(auditLog.action, MEMBER_ACTIONS)))
      .orderBy(desc(auditLog.createdAt))
      .limit(20),
    db.execute<{ open: number; upheld: number }>(sql`
      select
        count(*) filter (where f.resolved_at is null)::int as open,
        count(*) filter (where f.outcome = 'upheld')::int as upheld
      from flags f
      where (f.target_type = 'entry' and f.target_id in (select id from entries where author_id = ${user.id}))
         or (f.target_type = 'comment' and f.target_id in (select id from comments where author_id = ${user.id}))
    `),
    user.invitedById
      ? db.select({ role: users.role }).from(users).where(eq(users.id, user.invitedById)).limit(1)
      : Promise.resolve([] as { role: "member" | "moderator" | "founder" }[]),
  ]);
  const flagStats = flagRes.rows[0] ?? { open: 0, upheld: 0 };
  const refs = await loadMemberRefs(db, [user.id, user.invitedById ?? "", ...inviteeRows.map((r) => r.id), ...history.map((h) => h.actorId ?? "")]);
  return {
    user,
    self: refs.get(user.id)!,
    inviter: user.invitedById ? (refs.get(user.invitedById) ?? null) : null,
    inviterRole: inviterRows[0]?.role ?? null,
    invitees: inviteeRows.map((r) => refs.get(r.id)).filter((r): r is MemberRef => Boolean(r)),
    verifications: vers,
    openInvites: open.n,
    openFlagsAgainst: Number(flagStats.open ?? 0),
    upheldAgainst: Number(flagStats.upheld ?? 0),
    history: history.map((h) => ({
      id: h.id,
      action: h.action,
      actor: h.actorId ? (refs.get(h.actorId) ?? null) : null,
      createdAt: h.createdAt,
      reason: typeof (h.meta as { reason?: unknown }).reason === "string" ? ((h.meta as { reason: string }).reason) : null,
    })),
  };
}

/** Member lookup for the console (handle or name prefix). */
export async function searchMembers(db: DbOrTx, q: string, limit = 25) {
  const term = q.trim().toLowerCase().replace(/^@/, "").replace(/[%_\\]/g, "\\$&");
  if (!term) return [];
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`${users.handle} like ${term + "%"} or lower(${users.legalName}) like ${"%" + term + "%"} or ${users.email} like ${term + "%"}`)
    .orderBy(asc(users.memberNo))
    .limit(limit);
  const refs = await loadMemberRefs(db, rows.map((r) => r.id));
  return rows.map((r) => refs.get(r.id)).filter((r): r is MemberRef => Boolean(r));
}
