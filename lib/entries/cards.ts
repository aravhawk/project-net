import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { bookmarks, entries, signals, spaces, uploads, users, verifications } from "@/lib/db/schema";
import { excerpt } from "@/lib/format";
import { approvedMediaUrl } from "@/lib/media-sign";
import { toMemberRef } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import type { EntryKind, ProjectStatus } from "@/components/entry/kind-mark";

/** Characters of an entry body read for a card excerpt (the excerpt itself is 500 at most, after markdown is stripped). */
const EXCERPT_SOURCE_CHARS = 8000;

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
  // One round trip: the author, their avatar, the parent title and the viewer's own signal and save are joined or
  // selected alongside the entries, instead of four more queries after the first one answers.
  const cover = alias(uploads, "cover_upload");
  const avatar = alias(uploads, "avatar_upload");
  const parent = alias(entries, "parent_entry");
  const rows = await db
    .select({
      e: {
        id: entries.id,
        kind: entries.kind,
        title: entries.title,
        summary: entries.summary,
        // A feed row shows 240 to 500 characters. Do not ship whole articles over the wire to cut them down here.
        bodyMd: sql<string>`left(${entries.bodyMd}, ${EXCERPT_SOURCE_CHARS})`.as("body_md"),
        projectStatus: entries.projectStatus,
        tags: entries.tags,
        publishedAt: entries.publishedAt,
        signalCount: entries.signalCount,
        commentCount: entries.commentCount,
        hiddenAt: entries.hiddenAt,
        acceptedCommentId: entries.acceptedCommentId,
        coverUploadId: entries.coverUploadId,
        parentId: entries.parentId,
      },
      spaceSlug: spaces.slug,
      spaceName: spaces.name,
      coverStatus: cover.status,
      // A deleted or hidden project does not lend its title to its updates.
      parentTitle: parent.title,
      viewerSignaled: sql<boolean>`exists (select 1 from ${signals} where ${signals.entryId} = ${entries.id} and ${signals.userId} = ${viewerId})`,
      viewerBookmarked: sql<boolean>`exists (select 1 from ${bookmarks} where ${bookmarks.entryId} = ${entries.id} and ${bookmarks.userId} = ${viewerId})`,
      author: {
        id: users.id,
        handle: users.handle,
        legalName: users.legalName,
        memberNo: users.memberNo,
        avatarUploadId: users.avatarUploadId,
        avatarStatus: avatar.status,
        verified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
      },
    })
    .from(entries)
    .innerJoin(spaces, eq(spaces.id, entries.spaceId))
    .innerJoin(users, eq(users.id, entries.authorId))
    .leftJoin(cover, eq(cover.id, entries.coverUploadId))
    .leftJoin(avatar, eq(avatar.id, users.avatarUploadId))
    .leftJoin(parent, and(eq(parent.id, entries.parentId), isNull(parent.deletedAt), isNull(parent.hiddenAt)))
    .where(inArray(entries.id, ids));

  const byId = new Map<string, EntryCard>();
  for (const { e, spaceSlug, spaceName, coverStatus, parentTitle, viewerSignaled, viewerBookmarked, author } of rows) {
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
      viewerSignaled: Boolean(viewerSignaled),
      viewerBookmarked: Boolean(viewerBookmarked),
      hidden: Boolean(e.hiddenAt),
      resolved: Boolean(e.acceptedCommentId),
      coverUrl: coverStatus === "approved" ? approvedMediaUrl(e.coverUploadId, "thumb") : null,
      author: toMemberRef(author),
      space: { slug: spaceSlug, name: spaceName },
      parent: e.parentId ? { id: e.parentId, title: parentTitle } : null,
    });
  }
  return ids.map((id) => byId.get(id)).filter((c): c is EntryCard => Boolean(c));
}
