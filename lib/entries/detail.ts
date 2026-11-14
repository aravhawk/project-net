import "server-only";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { blocks, bookmarks, comments, entries, entryCollaborators, projectWatches, signals, spaces, uploads, users } from "@/lib/db/schema";
import type { Entry } from "@/lib/db/schema";
import { approvedMediaUrl } from "@/lib/media-sign";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import { COMMENT_EDIT_WINDOW_MS } from "./validation";
import { isBlockedEitherWay } from "./mentions";
import { findBacklinkIds } from "./service";

export type DetailViewer = { id: string; staff: boolean };

export type EntryDetail = {
  entry: Entry;
  author: MemberRef;
  space: { slug: string; name: string };
  parent: { id: string; title: string | null; status: Entry["projectStatus"] } | null;
  coverUrl: string | null;
  collaborators: MemberRef[];
  flags: {
    isAuthor: boolean;
    isStaff: boolean;
    signaled: boolean;
    bookmarked: boolean;
    watching: boolean;
    canPostUpdate: boolean;
    hidden: boolean;
  };
};

/**
 * Load one entry for the detail page, applying the visibility rule:
 * deleted is gone; hidden is only for the author and staff; inactive authors and blocked pairs are gone
 * (except to the author and staff).
 */
export async function loadEntryDetail(db: Db, viewer: DetailViewer, id: string): Promise<EntryDetail | null> {
  const [row] = await db
    .select({
      entry: entries,
      spaceSlug: spaces.slug,
      spaceName: spaces.name,
      coverStatus: uploads.status,
      authorStatus: users.status,
    })
    .from(entries)
    .innerJoin(spaces, eq(spaces.id, entries.spaceId))
    .innerJoin(users, eq(users.id, entries.authorId))
    .leftJoin(uploads, eq(uploads.id, entries.coverUploadId))
    .where(and(eq(entries.id, id), isNull(entries.deletedAt)))
    .limit(1);
  if (!row) return null;
  const { entry } = row;
  const isAuthor = entry.authorId === viewer.id;
  const privileged = isAuthor || viewer.staff;

  if (!privileged) {
    if (entry.hiddenAt || row.authorStatus !== "active") return null;
    if (await isBlockedEitherWay(db, viewer.id, entry.authorId)) return null;
  }

  // Collaborators who left the network (suspended, banned, deleted) are not listed.
  const collabRows =
    entry.kind === "project"
      ? await db
          .select({ id: entryCollaborators.userId })
          .from(entryCollaborators)
          .innerJoin(users, eq(users.id, entryCollaborators.userId))
          .where(and(eq(entryCollaborators.entryId, entry.id), eq(users.status, "active")))
      : [];

  const parentRow =
    entry.parentId && entry.kind === "update"
      ? (
          await db
            .select({ id: entries.id, title: entries.title, status: entries.projectStatus, deletedAt: entries.deletedAt, hiddenAt: entries.hiddenAt })
            .from(entries)
            .where(eq(entries.id, entry.parentId))
            .limit(1)
        )[0]
      : undefined;

  const [refs, mySignal, myBookmark, myWatch] = await Promise.all([
    loadMemberRefs(db, [entry.authorId, ...collabRows.map((c) => c.id)]),
    db.select({ n: signals.userId }).from(signals).where(and(eq(signals.entryId, entry.id), eq(signals.userId, viewer.id))).limit(1),
    db.select({ n: bookmarks.userId }).from(bookmarks).where(and(eq(bookmarks.entryId, entry.id), eq(bookmarks.userId, viewer.id))).limit(1),
    entry.kind === "project"
      ? db.select({ n: projectWatches.userId }).from(projectWatches).where(and(eq(projectWatches.entryId, entry.id), eq(projectWatches.userId, viewer.id))).limit(1)
      : Promise.resolve([]),
  ]);
  const author = refs.get(entry.authorId);
  if (!author) return null;

  return {
    entry,
    author,
    space: { slug: row.spaceSlug, name: row.spaceName },
    parent: parentRow && !parentRow.deletedAt && (!parentRow.hiddenAt || privileged) ? { id: parentRow.id, title: parentRow.title, status: parentRow.status } : null,
    coverUrl: row.coverStatus === "approved" ? approvedMediaUrl(entry.coverUploadId) : null,
    collaborators: collabRows.map((c) => refs.get(c.id)).filter((m): m is MemberRef => Boolean(m)),
    flags: {
      isAuthor,
      isStaff: viewer.staff,
      signaled: mySignal.length > 0,
      bookmarked: myBookmark.length > 0,
      watching: myWatch.length > 0,
      canPostUpdate: entry.kind === "project" && (isAuthor || collabRows.some((c) => c.id === viewer.id)),
      hidden: Boolean(entry.hiddenAt),
    },
  };
}

function visible(viewer: DetailViewer) {
  return and(
    isNull(entries.deletedAt),
    viewer.staff ? undefined : or(isNull(entries.hiddenAt), eq(entries.authorId, viewer.id)),
    sql`exists (select 1 from ${users} where ${users}.id = ${entries}.author_id and ${users}.status = 'active' and ${users}.deletion_requested_at is null)`,
    sql`not exists (select 1 from ${blocks} where (${blocks}.user_id = ${viewer.id} and ${blocks}.blocked_id = ${entries}.author_id) or (${blocks}.user_id = ${entries}.author_id and ${blocks}.blocked_id = ${viewer.id}))`,
  );
}

/** Ids of a project's updates, newest first. */
export async function listUpdateIds(db: Db, viewer: DetailViewer, projectId: string, limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.parentId, projectId), eq(entries.kind, "update"), visible(viewer)))
    .orderBy(desc(entries.publishedAt), asc(entries.id))
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Entries that link here, filtered through the visibility rule for this viewer. */
export async function listBacklinkIds(db: Db, viewer: DetailViewer, entryId: string): Promise<string[]> {
  const ids = await findBacklinkIds(db, entryId, 12);
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(inArray(entries.id, ids), visible(viewer)));
  const ok = new Set(rows.map((r) => r.id));
  return ids.filter((i) => ok.has(i)).slice(0, 6);
}

/** Who signaled this entry. Only ever shown to its author. */
export async function listSignalers(db: Db, entryId: string, limit = 100): Promise<MemberRef[]> {
  const rows = await db
    .select({ userId: signals.userId })
    .from(signals)
    .where(eq(signals.entryId, entryId))
    .orderBy(desc(signals.createdAt))
    .limit(limit);
  const refs = await loadMemberRefs(db, rows.map((r) => r.userId));
  return rows.map((r) => refs.get(r.userId)).filter((m): m is MemberRef => Boolean(m));
}

// ---------------------------------------------------------------- comments
export type CommentState = "ok" | "deleted" | "hidden" | "unavailable";

/** One comment as the discussion UI receives it. Body is withheld unless the viewer may read it. */
export type CommentNode = {
  id: string;
  depth: number;
  state: CommentState;
  author: MemberRef | null;
  bodyHtml: string;
  /** Raw markdown, only for the author while the edit window is open. */
  bodyMd: string | null;
  createdAt: string;
  edited: boolean;
  canEdit: boolean;
  canDelete: boolean;
  isEntryAuthor: boolean;
  children: CommentNode[];
};

/**
 * Load the whole thread for an entry as a tree, oldest first.
 * Deleted comments and comments by blocked or inactive members stay as placeholders only while replies hang off them.
 * Hidden comments keep their place; their text is only sent to the author and staff.
 */
export async function loadCommentTree(db: DbOrTx, viewer: DetailViewer, entry: Pick<Entry, "id" | "authorId">, now = new Date()): Promise<CommentNode[]> {
  const rows = await db
    .select({ c: comments, authorStatus: users.status })
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .where(eq(comments.entryId, entry.id))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  if (rows.length === 0) return [];

  const authorIds = [...new Set(rows.map((r) => r.c.authorId))];
  const [refs, blockRows] = await Promise.all([
    loadMemberRefs(db, authorIds),
    db
      .select({ a: blocks.userId, b: blocks.blockedId })
      .from(blocks)
      .where(or(eq(blocks.userId, viewer.id), eq(blocks.blockedId, viewer.id))),
  ]);
  const blocked = new Set(blockRows.map((b) => (b.a === viewer.id ? b.b : b.a)));

  const nodes = new Map<string, CommentNode>();
  for (const { c, authorStatus } of rows) {
    const mine = c.authorId === viewer.id;
    let state: CommentState = "ok";
    if (c.deletedAt) state = "deleted";
    else if (!mine && !viewer.staff && (blocked.has(c.authorId) || authorStatus !== "active")) state = "unavailable";
    else if (c.hiddenAt) state = "hidden";
    const canRead = state === "ok" || (state === "hidden" && (mine || viewer.staff));
    const canEdit = mine && state === "ok" && now.getTime() - c.createdAt.getTime() <= COMMENT_EDIT_WINDOW_MS;
    nodes.set(c.id, {
      id: c.id,
      depth: c.depth,
      state,
      author: state === "deleted" || state === "unavailable" ? null : (refs.get(c.authorId) ?? null),
      bodyHtml: canRead ? c.bodyHtml : "",
      bodyMd: canEdit ? c.bodyMd : null,
      createdAt: c.createdAt.toISOString(),
      edited: Boolean(c.editedAt),
      canEdit,
      canDelete: state !== "deleted" && (mine || viewer.staff),
      isEntryAuthor: c.authorId === entry.authorId,
      children: [],
    });
  }

  const roots: CommentNode[] = [];
  for (const { c } of rows) {
    const node = nodes.get(c.id)!;
    const parent = c.parentId ? nodes.get(c.parentId) : undefined;
    (parent ? parent.children : roots).push(node);
  }

  // Drop placeholders that carry no replies.
  const prune = (list: CommentNode[]): CommentNode[] =>
    list
      .map((n) => ({ ...n, children: prune(n.children) }))
      .filter((n) => (n.state === "deleted" || n.state === "unavailable" ? n.children.length > 0 : true));
  return prune(roots);
}

/** One readable comment by id, for pinning the accepted answer. */
export function findComment(tree: CommentNode[], id: string | null): CommentNode | null {
  if (!id) return null;
  for (const n of tree) {
    if (n.id === id) return n;
    const hit = findComment(n.children, id);
    if (hit) return hit;
  }
  return null;
}
