import "server-only";
import { and, desc, eq, like, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";

export const AUDIT_PAGE_SIZE = 40;

export type AuditRow = {
  id: string;
  action: string;
  actor: MemberRef | null;
  targetType: string | null;
  targetId: string | null;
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
  const [{ total }] = await db.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(auditLog).where(where);
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(opts.page ?? 1)), pages);
  const rows = await db
    .select()
    .from(auditLog)
    .where(and(where))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(AUDIT_PAGE_SIZE)
    .offset((page - 1) * AUDIT_PAGE_SIZE);
  const refs = await loadMemberRefs(db, rows.map((r) => r.actorId ?? ""));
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
      meta: r.meta,
      createdAt: r.createdAt,
    })),
  };
}
