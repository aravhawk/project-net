import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { bookmarks, entries, signals, spaces, uploads } from "@/lib/db/schema";
import { excerpt } from "@/lib/format";
import { approvedMediaUrl } from "@/lib/media-sign";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import type { EntryKind, ProjectStatus } from "@/components/entry/kind-mark";

/** Everything a feed row needs. Produced only by hydrateEntryCards. */
export type EntryCard = {
  id: string;
  kind: EntryKind;
  title: string | null;
  summary: string | null;
  excerpt: string;
  projectStatus: ProjectStatus | null;
  tags: string[];
  publishedAt: Date;
  signalCount: number;
  commentCount: number;
  viewerSignaled: boolean;
  viewerBookmarked: boolean;
  hidden: boolean;
  resolved: boolean;
  coverUrl: string | null;
  author: MemberRef;
  space: { slug: string; name: string };
  parent: { id: string; title: string | null } | null;
};

/**
 * Hydrate entry ids into cards, preserving the input order. Visibility filtering (deleted, hidden,
 * blocked authors) is the caller's job in the id query; this only drops rows that no longer exist.
 */
export async function hydrateEntryCards(db: DbOrTx, ids: string[], viewerId: string): Promise<EntryCard[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      e: entries,
      spaceSlug: spaces.slug,
      spaceName: spaces.name,
      coverStatus: uploads.status,
    })
    .from(entries)
    .innerJoin(spaces, eq(spaces.id, entries.spaceId))
    .leftJoin(uploads, eq(uploads.id, entries.coverUploadId))
    .where(inArray(entries.id, ids));

  const parentIds = rows.map((r) => r.e.parentId).filter((x): x is string => Boolean(x));
  const [authors, parents, mySignals, myBookmarks] = await Promise.all([
    loadMemberRefs(db, rows.map((r) => r.e.authorId)),
    parentIds.length
      ? // A deleted or hidden project does not lend its title to its updates.
        db
          .select({ id: entries.id, title: entries.title })
          .from(entries)
          .where(and(inArray(entries.id, parentIds), isNull(entries.deletedAt), isNull(entries.hiddenAt)))
      : Promise.resolve([]),
    db
      .select({ id: signals.entryId })
      .from(signals)
      .where(and(eq(signals.userId, viewerId), inArray(signals.entryId, ids))),
    db
      .select({ id: bookmarks.entryId })
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, viewerId), inArray(bookmarks.entryId, ids))),
  ]);
  const parentMap = new Map(parents.map((p) => [p.id, p]));
  const signaled = new Set(mySignals.map((s) => s.id));
  const saved = new Set(myBookmarks.map((b) => b.id));

  const byId = new Map<string, EntryCard>();
  for (const { e, spaceSlug, spaceName, coverStatus } of rows) {
    const author = authors.get(e.authorId);
    if (!author) continue;
    byId.set(e.id, {
      id: e.id,
      kind: e.kind,
      title: e.title,
      summary: e.summary,
      excerpt: excerpt(e.bodyMd, e.kind === "note" ? 500 : 240),
      projectStatus: e.projectStatus,
      tags: e.tags,
      publishedAt: e.publishedAt,
      signalCount: e.signalCount,
      commentCount: e.commentCount,
      viewerSignaled: signaled.has(e.id),
      viewerBookmarked: saved.has(e.id),
      hidden: Boolean(e.hiddenAt),
      resolved: Boolean(e.acceptedCommentId),
      coverUrl: coverStatus === "approved" ? approvedMediaUrl(e.coverUploadId, "thumb") : null,
      author,
      space: { slug: spaceSlug, name: spaceName },
      parent: e.parentId ? (parentMap.get(e.parentId) ?? { id: e.parentId, title: null }) : null,
    });
  }
  return ids.map((id) => byId.get(id)).filter((c): c is EntryCard => Boolean(c));
}
