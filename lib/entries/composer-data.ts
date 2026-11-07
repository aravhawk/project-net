import "server-only";
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { entries, entryCollaborators, spaceMembers, spaces } from "@/lib/db/schema";

/** Spaces a new entry can go in (not archived), in display order. */
export async function listOpenSpaces(db: Db) {
  return db
    .select({ id: spaces.id, name: spaces.name, slug: spaces.slug })
    .from(spaces)
    .where(isNull(spaces.archivedAt))
    .orderBy(asc(spaces.position), asc(spaces.name));
}

/** The space to preselect: the member's first joined space, or the only space if there is just one. */
export async function defaultSpaceId(db: Db, userId: string, open: { id: string }[]) {
  if (open.length === 1) return open[0].id;
  const joined = await db
    .select({ id: spaceMembers.spaceId })
    .from(spaceMembers)
    .where(eq(spaceMembers.userId, userId))
    .orderBy(asc(spaceMembers.joinedAt));
  const openIds = new Set(open.map((s) => s.id));
  return joined.find((j) => openIds.has(j.id))?.id ?? "";
}

/** Projects the member owns or collaborates on (where they can post updates), newest first. */
export async function listPostableProjects(db: Db, userId: string) {
  const collab = db.select({ id: entryCollaborators.entryId }).from(entryCollaborators).where(eq(entryCollaborators.userId, userId));
  return db
    .select({ id: entries.id, title: entries.title, spaceId: entries.spaceId })
    .from(entries)
    .where(
      and(eq(entries.kind, "project"), isNull(entries.deletedAt), isNull(entries.hiddenAt), or(eq(entries.authorId, userId), inArray(entries.id, collab))),
    )
    .orderBy(desc(entries.publishedAt))
    .then((rows) => rows.map((r) => ({ id: r.id, title: r.title ?? "Untitled project", spaceId: r.spaceId })));
}
