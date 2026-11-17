import "server-only";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { auditLog, comments, entries, spaces, users } from "@/lib/db/schema";
import { loadStaffRefs, type StaffRef } from "@/lib/moderation/queries";

export const AUDIT_PAGE_SIZE = 40;

/** What an audit row acted on, in words and (where a page exists) as a link. */
export type AuditTarget = { type: string; id: string; label: string; href: string | null; /** Members only: has a verified connection, so the checkmark shows beside the name. */ verified?: boolean };

export type AuditRow = {
  id: string;
  action: string;
  actor: StaffRef | null;
  targetType: string | null;
  targetId: string | null;
  target: AuditTarget | null;
  meta: Record<string, unknown>;
  createdAt: Date;
};

/** Distinct action names (for the filter), most common first. */
export async function listAuditActions(db: DbOrTx): Promise<string[]> {
  const rows = await db
    .select({ action: auditLog.action, n: sql<number>`count(*)`.mapWith(Number) })
    .from(auditLog)
    .groupBy(auditLog.action)
    .orderBy(desc(sql`count(*)`), auditLog.action)
    .limit(200);
  return rows.map((r) => r.action);
}

/**
 * Newest first. `action` filters to an exact action or, when it ends in ".*", to a prefix group ("flag.*").
 * Pagination is by page number; the log is append-only and read rarely, so offsets are fine here.
 */
export async function listAuditLog(db: DbOrTx, opts: { action?: string; page?: number }) {
  const action = opts.action?.trim();
  const where = action
    ? action.endsWith(".*")
      ? like(auditLog.action, `${action.slice(0, -2).replace(/[%_\\]/g, "\\$&")}.%`)
      : eq(auditLog.action, action)
    : undefined;
  const pageRows = (n: number) =>
    db
      .select()
      .from(auditLog)
      .where(and(where))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(AUDIT_PAGE_SIZE)
      .offset((n - 1) * AUDIT_PAGE_SIZE);
  // The count and the requested page are read together. Only a page past the end (a stale link) needs a second read,
  // of the last page, which is what the count clamps it to.
  const requested = Math.max(1, Math.floor(opts.page ?? 1));
  const [[{ total }], first] = await Promise.all([
    db.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(auditLog).where(where),
    pageRows(requested),
  ]);
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  const page = Math.min(requested, pages);
  const rows = page === requested ? first : await pageRows(page);
  const [refs, targets] = await Promise.all([loadStaffRefs(db, rows.map((r) => r.actorId ?? "")), resolveTargets(db, rows)]);
  return {
    total,
    page,
    pages,
    rows: rows.map<AuditRow>((r) => ({
      id: r.id,
      action: r.action,
      actor: r.actorId ? (refs.get(r.actorId) ?? null) : null,
      targetType: r.targetType,
      targetId: r.targetId,
      target: r.targetType && r.targetId ? (targets.get(`${r.targetType}:${r.targetId}`) ?? fallbackTarget(r.targetType, r.targetId)) : null,
      meta: r.meta,
      createdAt: r.createdAt,
    })),
  };
}

const TARGET_NOUN: Record<string, string> = {
  user: "Member",
  entry: "Entry",
  comment: "Comment",
  space: "Space",
  upload: "Image",
  invite: "Invite",
};

function fallbackTarget(type: string, id: string): AuditTarget {
  return { type, id, label: `${TARGET_NOUN[type] ?? type} ${id.slice(0, 8)}`, href: null };
}

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Look up names and links for the targets on one page of the log, one query per kind. */
async function resolveTargets(db: DbOrTx, rows: { targetType: string | null; targetId: string | null }[]) {
  const ids = (type: string) => [...new Set(rows.filter((r) => r.targetType === type && r.targetId && isUuid(r.targetId)).map((r) => r.targetId!))];
  const [userIds, entryIds, commentIds, spaceIds] = [ids("user"), ids("entry"), ids("comment"), ids("space")];
  const [u, e, c, sp] = await Promise.all([
    userIds.length ? db.select({ id: users.id, handle: users.handle, name: users.legalName, status: users.status, verified: sql<boolean>`exists (select 1 from verifications v where v.user_id = "users"."id")` }).from(users).where(inArray(users.id, userIds)) : [],
    entryIds.length ? db.select({ id: entries.id, title: entries.title, kind: entries.kind }).from(entries).where(inArray(entries.id, entryIds)) : [],
    commentIds.length ? db.select({ id: comments.id, entryId: comments.entryId }).from(comments).where(inArray(comments.id, commentIds)) : [],
    spaceIds.length ? db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(inArray(spaces.id, spaceIds)) : [],
  ]);
  const out = new Map<string, AuditTarget>();
  for (const x of u) {
    out.set(`user:${x.id}`, {
      type: "user",
      id: x.id,
      label: x.status === "deleted" ? "Former member" : x.name,
      href: `/mod/members/${x.handle}`,
      verified: x.status !== "deleted" && Boolean(x.verified),
    });
  }
  for (const x of e) out.set(`entry:${x.id}`, { type: "entry", id: x.id, label: x.title || `${x.kind[0].toUpperCase()}${x.kind.slice(1)} entry`, href: `/e/${x.id}` });
  for (const x of c) out.set(`comment:${x.id}`, { type: "comment", id: x.id, label: "Comment", href: `/e/${x.entryId}` });
  for (const x of sp) out.set(`space:${x.id}`, { type: "space", id: x.id, label: x.name, href: "/admin/spaces" });
  for (const r of rows) {
    if (r.targetType === "upload" && r.targetId) out.set(`upload:${r.targetId}`, { type: "upload", id: r.targetId, label: "Image", href: null });
  }
  return out;
}
