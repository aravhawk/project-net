import "server-only";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db, DbOrTx } from "@/lib/db";
import { blocks, bookmarks, comments, entries, entryCollaborators, projectWatches, signals, spaces, uploads, users, verifications } from "@/lib/db/schema";
import type { Entry } from "@/lib/db/schema";
import { approvedMediaUrl } from "@/lib/media-sign";
import { isStaffRole } from "@/lib/roles";
import { toMemberRef, type MemberRefRow } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import { hydrateEntryCards, type EntryCard } from "./cards";
import { COMMENT_EDIT_WINDOW_MS } from "./validation";
import { findBacklinkIds } from "./service";

/** `administrator` is only for the delete control: staff may delete a member's work, only an administrator may delete staff work. */
export type DetailViewer = { id: string; staff: boolean; administrator?: boolean };

/** Who may delete: the author, or staff, except that only an administrator may delete the work of other staff. */
const mayDelete = (viewer: DetailViewer, mine: boolean, authorRole: string | null) => mine || (viewer.staff && (viewer.administrator === true || !isStaffRole(authorRole)));

/** The entry columns the detail page reads. The search vector and, for titled entries, the markdown are not loaded. */
export type DetailEntry = Pick<
  Entry,
  | "id"
  | "kind"
  | "authorId"
  | "parentId"
  | "title"
  | "summary"
  | "bodyHtml"
  | "projectStatus"
  | "tags"
  | "links"
  | "coverUploadId"
  | "acceptedCommentId"
  | "signalCount"
  | "commentCount"
  | "publishedAt"
  | "editedAt"
  | "hiddenAt"
> & {
  /** Markdown source, only loaded when the headline falls back to it (no title, not an update). Null otherwise. */
  bodyMd: string | null;
};

export type EntryDetail = {
  entry: DetailEntry;
  author: MemberRef;
  space: { slug: string; name: string };
  parent: { id: string; title: string | null; status: Entry["projectStatus"] } | null;
  coverUrl: string | null;
  collaborators: MemberRef[];
  flags: {
    isAuthor: boolean;
    isStaff: boolean;
    canDelete: boolean;
    signaled: boolean;
    bookmarked: boolean;
    watching: boolean;
    canPostUpdate: boolean;
    hidden: boolean;
  };
};

/** Member ref columns for `toMemberRef`, from `users` and the status column of its joined avatar upload. */
function memberRefColumns<S>(avatarStatus: S) {
  return {
    id: users.id,
    handle: users.handle,
    legalName: users.legalName,
    memberNo: users.memberNo,
    avatarUploadId: users.avatarUploadId,
    avatarStatus,
    verified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
  };
}

/**
 * Load one entry for the detail page, applying the visibility rule:
 * deleted is gone; hidden is only for the author and staff; inactive authors and blocked pairs are gone
 * (except to the author and staff).
 *
 * One round trip: the block check, the parent, the author's ref and the viewer's own signal, save and watch are
 * joined or selected alongside the entry, and the collaborators are read at the same time (they only depend on the id).
 */
export async function loadEntryDetail(db: Db, viewer: DetailViewer, id: string): Promise<EntryDetail | null> {
  const cover = alias(uploads, "cover_upload");
  const avatar = alias(uploads, "avatar_upload");
  const parent = alias(entries, "parent_entry");
  const parentAuthor = alias(users, "parent_author");
  const [[row], collabRows] = await Promise.all([
    db
      .select({
        entry: {
          id: entries.id,
          kind: entries.kind,
          authorId: entries.authorId,
          parentId: entries.parentId,
          title: entries.title,
          summary: entries.summary,
          bodyHtml: entries.bodyHtml,
          // Same condition as the page's headline fallback; every other entry would ship its whole markdown for nothing.
          bodyMd: sql<string | null>`case when coalesce(${entries.title}, '') = '' and ${entries.kind} <> 'update' then ${entries.bodyMd} end`.as("body_md"),
          projectStatus: entries.projectStatus,
          tags: entries.tags,
          links: entries.links,
          coverUploadId: entries.coverUploadId,
          acceptedCommentId: entries.acceptedCommentId,
          signalCount: entries.signalCount,
          commentCount: entries.commentCount,
          publishedAt: entries.publishedAt,
          editedAt: entries.editedAt,
          hiddenAt: entries.hiddenAt,
        },
        spaceSlug: spaces.slug,
        spaceName: spaces.name,
        coverStatus: cover.status,
        authorStatus: users.status,
        authorRole: users.role,
        authorDeletionRequestedAt: users.deletionRequestedAt,
        author: memberRefColumns(avatar.status),
        parentAuthorStatus: parentAuthor.status,
        parentAuthorDeletionRequestedAt: parentAuthor.deletionRequestedAt,
        parentRowId: parent.id,
        parentTitle: parent.title,
        parentStatus: parent.projectStatus,
        parentDeletedAt: parent.deletedAt,
        parentHiddenAt: parent.hiddenAt,
        blocked: sql<boolean>`exists (select 1 from ${blocks} where (${blocks.userId} = ${viewer.id} and ${blocks.blockedId} = ${entries.authorId}) or (${blocks.userId} = ${entries.authorId} and ${blocks.blockedId} = ${viewer.id}))`,
        signaled: sql<boolean>`exists (select 1 from ${signals} where ${signals.entryId} = ${entries.id} and ${signals.userId} = ${viewer.id})`,
        bookmarked: sql<boolean>`exists (select 1 from ${bookmarks} where ${bookmarks.entryId} = ${entries.id} and ${bookmarks.userId} = ${viewer.id})`,
        watching: sql<boolean>`exists (select 1 from ${projectWatches} where ${projectWatches.entryId} = ${entries.id} and ${projectWatches.userId} = ${viewer.id})`,
      })
      .from(entries)
      .innerJoin(spaces, eq(spaces.id, entries.spaceId))
      .innerJoin(users, eq(users.id, entries.authorId))
      .leftJoin(cover, eq(cover.id, entries.coverUploadId))
      .leftJoin(avatar, eq(avatar.id, users.avatarUploadId))
      .leftJoin(parent, eq(parent.id, entries.parentId))
      .leftJoin(parentAuthor, eq(parentAuthor.id, parent.authorId))
      .where(and(eq(entries.id, id), isNull(entries.deletedAt)))
      .limit(1),
    // Collaborators who left the network (suspended, banned, deleted) are not listed. Only projects have any.
    db
      .select(memberRefColumns(uploads.status))
      .from(entryCollaborators)
      .innerJoin(users, eq(users.id, entryCollaborators.userId))
      .leftJoin(uploads, eq(uploads.id, users.avatarUploadId))
      .where(and(eq(entryCollaborators.entryId, id), eq(users.status, "active"))),
  ]);
  if (!row) return null;
  const { entry } = row;
  const isAuthor = entry.authorId === viewer.id;
  const privileged = isAuthor || viewer.staff;

  if (!privileged) {
    if (entry.hiddenAt || row.authorStatus !== "active" || row.authorDeletionRequestedAt) return null;
    if (row.blocked) return null;
  }

  const collaborators = entry.kind === "project" ? collabRows.map(toMemberRef) : [];
  // An update's project, unless it is deleted, or hidden from this viewer.
  const parentShown =
    entry.parentId && entry.kind === "update" && row.parentRowId && !row.parentDeletedAt && (privileged || (!row.parentHiddenAt && row.parentAuthorStatus === "active" && !row.parentAuthorDeletionRequestedAt));

  return {
    entry,
    author: toMemberRef(row.author),
    space: { slug: row.spaceSlug, name: row.spaceName },
    parent: parentShown && row.parentRowId ? { id: row.parentRowId, title: row.parentTitle, status: row.parentStatus } : null,
    coverUrl: row.coverStatus === "approved" ? approvedMediaUrl(entry.coverUploadId) : null,
    collaborators,
    flags: {
      isAuthor,
      isStaff: viewer.staff,
      canDelete: mayDelete(viewer, isAuthor, row.authorRole),
      signaled: Boolean(row.signaled),
      bookmarked: Boolean(row.bookmarked),
      watching: entry.kind === "project" && Boolean(row.watching),
      canPostUpdate: entry.kind === "project" && (isAuthor || collaborators.some((c) => c.id === viewer.id)),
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

/** Backlinks the detail page shows at most. */
const BACKLINK_LIMIT = 6;

/**
 * Cards for the entries that link here, filtered through the visibility rule for this viewer, newest first.
 * Two round trips: the visibility check and the hydration of the candidates run side by side, and the cards of
 * candidates that fail the check are dropped. That hydrates up to twice the cards shown, which is cheaper than waiting.
 */
export async function loadBacklinkCards(db: Db, viewer: DetailViewer, entryId: string): Promise<EntryCard[]> {
  const ids = await findBacklinkIds(db, entryId, BACKLINK_LIMIT * 2);
  if (ids.length === 0) return [];
  const [rows, cards] = await Promise.all([
    db
      .select({ id: entries.id })
      .from(entries)
      .where(and(inArray(entries.id, ids), visible(viewer))),
    hydrateEntryCards(db, ids, viewer.id),
  ]);
  const ok = new Set(rows.map((r) => r.id));
  const shown = new Set(ids.filter((i) => ok.has(i)).slice(0, BACKLINK_LIMIT));
  return cards.filter((c) => shown.has(c.id));
}

/** Who signaled this entry, newest first. Only ever shown to its author. One round trip. */
export async function listSignalers(db: Db, entryId: string, limit = 100): Promise<MemberRef[]> {
  const rows = await db
    .select(memberRefColumns(uploads.status))
    .from(signals)
    .innerJoin(users, eq(users.id, signals.userId))
    .leftJoin(uploads, eq(uploads.id, users.avatarUploadId))
    .where(eq(signals.entryId, entryId))
    .orderBy(desc(signals.createdAt))
    .limit(limit);
  return rows.map(toMemberRef);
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
 * One round trip: each comment's author ref and whether the viewer and the author block each other come with it.
 */
export async function loadCommentTree(db: DbOrTx, viewer: DetailViewer, entry: Pick<Entry, "id" | "authorId">, now = new Date()): Promise<CommentNode[]> {
  // Markdown is only sent back for editing, so only the viewer's own recent comments need it. The minute of slack keeps
  // this cutoff looser than the exact edit window check below.
  const editableSince = new Date(now.getTime() - COMMENT_EDIT_WINDOW_MS - 60_000);
  const rows = await db
    .select({
      c: {
        id: comments.id,
        authorId: comments.authorId,
        parentId: comments.parentId,
        depth: comments.depth,
        bodyHtml: comments.bodyHtml,
        bodyMd: sql<string | null>`case when ${comments.authorId} = ${viewer.id} and ${comments.createdAt} >= ${editableSince.toISOString()}::timestamptz then ${comments.bodyMd} end`.as("body_md"),
        createdAt: comments.createdAt,
        editedAt: comments.editedAt,
        deletedAt: comments.deletedAt,
        hiddenAt: comments.hiddenAt,
      },
      authorStatus: users.status,
      authorRole: users.role,
      authorDeletionRequestedAt: users.deletionRequestedAt,
      author: memberRefColumns(uploads.status),
      blocked: sql<boolean>`exists (select 1 from ${blocks} where (${blocks.userId} = ${viewer.id} and ${blocks.blockedId} = ${comments.authorId}) or (${blocks.userId} = ${comments.authorId} and ${blocks.blockedId} = ${viewer.id}))`,
    })
    .from(comments)
    // A left join: a deleted member with nobody to keep in the lineage has no users row, but a comment that others
    // replied to stays as an emptied placeholder so the thread keeps its shape.
    .leftJoin(users, eq(users.id, comments.authorId))
    .leftJoin(uploads, eq(uploads.id, users.avatarUploadId))
    .where(eq(comments.entryId, entry.id))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  if (rows.length === 0) return [];

  const nodes = new Map<string, CommentNode>();
  for (const { c, authorStatus, authorRole, authorDeletionRequestedAt, author, blocked } of rows) {
    const mine = c.authorId === viewer.id;
    let state: CommentState = "ok";
    if (c.deletedAt) state = "deleted";
    else if (!author.id || (!mine && !viewer.staff && (blocked || authorStatus !== "active" || authorDeletionRequestedAt))) state = "unavailable";
    else if (c.hiddenAt) state = "hidden";
    const canRead = state === "ok" || (state === "hidden" && (mine || viewer.staff));
    const canEdit = mine && state === "ok" && now.getTime() - c.createdAt.getTime() <= COMMENT_EDIT_WINDOW_MS;
    nodes.set(c.id, {
      id: c.id,
      depth: c.depth,
      state,
      author: state === "deleted" || state === "unavailable" || !author.id ? null : toMemberRef(author as MemberRefRow),
      bodyHtml: canRead ? c.bodyHtml : "",
      bodyMd: canEdit ? c.bodyMd : null,
      createdAt: c.createdAt.toISOString(),
      edited: Boolean(c.editedAt),
      canEdit,
      canDelete: state !== "deleted" && mayDelete(viewer, mine, authorRole),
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
