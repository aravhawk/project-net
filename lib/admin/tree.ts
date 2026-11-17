import "server-only";
import { asc, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { users } from "@/lib/db/schema";
import type { Role } from "@/lib/roles";

export type TreeNode = {
  id: string;
  handle: string;
  legalName: string;
  verified: boolean;
  memberNo: number;
  role: Role;
  status: "pending_verification" | "active" | "suspended" | "banned" | "deleted";
  joinedAt: Date;
  /** Total members below this one. */
  descendants: number;
  children: TreeNode[];
};

/**
 * The full invite lineage, administrators (and any member without an inviter) at the roots. Plain serializable objects so a
 * client component can render it. Cycle-safe: a node is attached at most once.
 */
export async function getInviteTree(db: DbOrTx): Promise<{ roots: TreeNode[]; total: number }> {
  const rows = await db
    .select({
      id: users.id,
      handle: users.handle,
      legalName: users.legalName,
      verified: sql<boolean>`exists (select 1 from verifications v where v.user_id = "users"."id")`,
      memberNo: users.memberNo,
      role: users.role,
      status: users.status,
      createdAt: users.createdAt,
      invitedById: users.invitedById,
    })
    .from(users)
    .orderBy(asc(users.memberNo));

  const nodes = new Map<string, TreeNode>(
    rows.map((r) => [
      r.id,
      { id: r.id, handle: r.handle, legalName: r.status === "deleted" ? "Former member" : r.legalName, verified: r.status !== "deleted" && Boolean(r.verified), memberNo: r.memberNo, role: r.role, status: r.status, joinedAt: r.createdAt, descendants: 0, children: [] },
    ]),
  );
  const roots: TreeNode[] = [];
  const attached = new Set<string>();
  for (const r of rows) {
    const node = nodes.get(r.id)!;
    const parent = r.invitedById ? nodes.get(r.invitedById) : undefined;
    if (parent && parent.id !== node.id) {
      parent.children.push(node);
      attached.add(node.id);
    } else roots.push(node);
  }
  // Anything unreachable from a root (an invite cycle) is surfaced as a root rather than lost.
  const seen = new Set<string>();
  const walk = (n: TreeNode): number => {
    if (seen.has(n.id)) return 0;
    seen.add(n.id);
    n.descendants = n.children.reduce((sum, c) => sum + 1 + walk(c), 0);
    return n.descendants;
  };
  roots.forEach(walk);
  for (const n of nodes.values()) {
    if (seen.has(n.id)) continue;
    roots.push(n);
    walk(n);
  }
  roots.sort((a, b) => Number(b.role === "founder") - Number(a.role === "founder") || a.memberNo - b.memberNo);
  return { roots, total: rows.length };
}
