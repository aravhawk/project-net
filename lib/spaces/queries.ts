import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { entries, spaceMembers, spaces, users } from "@/lib/db/schema";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";

export type SpaceSummary = {
  id: string;
  slug: string;
  name: string;
  description: string;
  memberCount: number;
  entriesThisWeek: number;
  role: "member" | "steward" | null;
};

const summarySelect = (viewerId: string) => ({
  id: spaces.id,
  slug: spaces.slug,
  name: spaces.name,
  description: spaces.description,
  memberCount: sql<number>`(select count(*) from ${spaceMembers} sm where sm.space_id = ${spaces}.id)`.mapWith(Number),
  entriesThisWeek: sql<number>`(select count(*) from ${entries} e where e.space_id = ${spaces}.id and e.deleted_at is null and e.hidden_at is null and e.published_at > now() - interval '7 days')`.mapWith(
    Number,
  ),
  role: sql<"member" | "steward" | null>`(select sm.role from ${spaceMembers} sm where sm.space_id = ${spaces}.id and sm.user_id = ${viewerId})`,
});

/** Every active space with counts and the viewer's role. */
export async function listSpaces(db: DbOrTx, viewerId: string): Promise<SpaceSummary[]> {
  return db
    .select(summarySelect(viewerId))
    .from(spaces)
    .where(isNull(spaces.archivedAt))
    .orderBy(asc(spaces.position), asc(spaces.name));
}

export async function getSpaceBySlug(db: DbOrTx, slug: string, viewerId: string): Promise<SpaceSummary | null> {
  const [row] = await db.select(summarySelect(viewerId)).from(spaces).where(eq(spaces.slug, slug)).limit(1);
  return row ?? null;
}

export async function listStewards(db: DbOrTx, spaceId: string): Promise<MemberRef[]> {
  const rows = await db
    .select({ id: spaceMembers.userId })
    .from(spaceMembers)
    .innerJoin(users, eq(users.id, spaceMembers.userId))
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.role, "steward"), eq(users.status, "active")))
    .orderBy(asc(spaceMembers.joinedAt));
  const refs = await loadMemberRefs(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => refs.get(r.id)).filter((m): m is MemberRef => Boolean(m));
}

/** Spaces the viewer has joined, in display order. */
export async function listJoinedSpaces(db: DbOrTx, viewerId: string) {
  return db
    .select({ id: spaces.id, slug: spaces.slug, name: spaces.name })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
    .where(and(eq(spaceMembers.userId, viewerId), isNull(spaces.archivedAt)))
    .orderBy(asc(spaces.position), asc(spaces.name));
}
