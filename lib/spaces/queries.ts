import "server-only";
import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { entries, spaceMembers, spaces, uploads, users, verifications } from "@/lib/db/schema";
import { toMemberRef } from "@/lib/members/refs";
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
  return stewardsWhere(db, eq(spaceMembers.spaceId, spaceId));
}

/** listStewards by the space's slug, so a page can read the stewards alongside the space instead of after it. */
export async function listStewardsBySlug(db: DbOrTx, slug: string): Promise<MemberRef[]> {
  return stewardsWhere(db, sql`${spaceMembers.spaceId} = (select s.id from ${spaces} s where s.slug = ${slug})`);
}

// Active stewards in the order they joined, with their display refs joined in (one query, not two).
async function stewardsWhere(db: DbOrTx, space: SQL): Promise<MemberRef[]> {
  const avatar = alias(uploads, "avatar_upload");
  const rows = await db
    .select({
      id: users.id,
      handle: users.handle,
      legalName: users.legalName,
      memberNo: users.memberNo,
      avatarUploadId: users.avatarUploadId,
      avatarStatus: avatar.status,
      verified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
    })
    .from(spaceMembers)
    .innerJoin(users, eq(users.id, spaceMembers.userId))
    .leftJoin(avatar, eq(avatar.id, users.avatarUploadId))
    .where(and(space, eq(spaceMembers.role, "steward"), eq(users.status, "active")))
    .orderBy(asc(spaceMembers.joinedAt));
  return rows.map(toMemberRef);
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
