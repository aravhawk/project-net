import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import {
  comments,
  entries,
  entryCollaborators,
  projectWatches,
  spaces,
  uploads,
  users,
  type Entry,
  type User,
} from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { rateLimit } from "@/lib/rate-limit";
import { renderMarkdown } from "@/lib/markdown";
import { screenText } from "@/lib/identity/screening";
import { isStaff } from "@/lib/auth/viewer";
import { assertCanModerateContent } from "@/lib/moderation/authz";
import { linkRunToEntry } from "@/lib/agents/remix";
import { isBlockedEitherWay, resolveMentionTargets } from "./mentions";
import { assertEntryLinks, assertEntryNotSpam } from "./spam";
import { parseEntryInput, type EntryInput } from "./validation";

export type Actor = Pick<User, "id" | "role">;

export const MAX_COLLABORATORS = 10;

// ------------------------------------------------------------------ helpers
/** Block only severe text. Ambiguous text publishes and is recorded in the audit log for moderators. */
async function screenEntryText(parts: Array<string | null | undefined>) {
  const text = parts.filter(Boolean).join("\n");
  const result = await screenText(text);
  if (result.severity === "severe") {
    throw new UserError("This can’t be published because it may break the community guidelines. Edit it and try again.", "screened");
  }
  return result;
}

async function loadEntry(db: DbOrTx, id: string) {
  const [row] = await db.select().from(entries).where(and(eq(entries.id, id), isNull(entries.deletedAt))).limit(1);
  if (!row) throw new UserError("This entry is no longer available.", "not_found");
  return row;
}

/** Can this member post updates to the project? Owner or collaborator. */
export async function canPostUpdate(db: DbOrTx, userId: string, projectId: string) {
  const [project] = await db
    .select({ authorId: entries.authorId })
    .from(entries)
    .where(and(eq(entries.id, projectId), eq(entries.kind, "project"), isNull(entries.deletedAt)))
    .limit(1);
  if (!project) return false;
  if (project.authorId === userId) return true;
  const [collab] = await db
    .select({ u: entryCollaborators.userId })
    .from(entryCollaborators)
    .where(and(eq(entryCollaborators.entryId, projectId), eq(entryCollaborators.userId, userId)))
    .limit(1);
  return Boolean(collab);
}

async function requireSpace(db: DbOrTx, spaceId: string, currentSpaceId?: string) {
  const [space] = await db.select({ id: spaces.id, archivedAt: spaces.archivedAt }).from(spaces).where(eq(spaces.id, spaceId)).limit(1);
  if (!space || (space.archivedAt && space.id !== currentSpaceId)) throw new UserError("Choose an active space.", "space");
  return space.id;
}

/** A cover must be the author's own cover upload. */
async function requireOwnCover(db: DbOrTx, actorId: string, input: EntryInput) {
  if (!("coverUploadId" in input) || !input.coverUploadId) return;
  const [upload] = await db
    .select({ id: uploads.id })
    .from(uploads)
    .where(and(eq(uploads.id, input.coverUploadId), eq(uploads.ownerId, actorId), eq(uploads.purpose, "cover")))
    .limit(1);
  if (!upload) throw new UserError("That cover image is not available. Upload it again.", "cover");
}

/** Fields that come from the validated input and are written to the entries row. */
function rowFields(input: EntryInput) {
  switch (input.kind) {
    case "project":
      return {
        title: input.title,
        summary: input.summary,
        projectStatus: input.projectStatus,
        links: input.links,
        coverUploadId: input.coverUploadId,
        tags: input.tags,
        bodyMd: input.body,
      };
    case "update":
      return { title: input.title, tags: input.tags, bodyMd: input.body };
    case "research":
      return { title: input.title, summary: input.summary, links: input.links, coverUploadId: input.coverUploadId, tags: input.tags, bodyMd: input.body };
    case "ask":
      return { title: input.title, tags: input.tags, bodyMd: input.body };
    case "note":
      return { tags: input.tags, bodyMd: input.body };
  }
}

function screenParts(input: EntryInput) {
  return [
    "title" in input ? input.title : null,
    "summary" in input ? input.summary : null,
    input.body,
  ];
}

// ------------------------------------------------------------------ create
export async function createEntry(db: Db, actor: Actor, rawInput: unknown): Promise<{ id: string }> {
  const input = parseEntryInput(rawInput);

  let spaceId: string;
  let parent: Entry | null = null;
  if (input.kind === "update") {
    parent = await loadEntry(db, input.parentId).catch(() => {
      throw new UserError("Choose a project to post this update to.", "parent");
    });
    if (parent.kind !== "project" || parent.hiddenAt) throw new UserError("Choose a project to post this update to.", "parent");
    if (!(await canPostUpdate(db, actor.id, parent.id))) {
      throw new UserError("Only a project’s owner and collaborators can post updates.", "forbidden");
    }
    spaceId = parent.spaceId;
  } else {
    spaceId = await requireSpace(db, input.spaceId);
  }

  await requireOwnCover(db, actor.id, input);
  const screening = await screenEntryText(screenParts(input));
  await assertEntryNotSpam(db, actor, input);
  await rateLimit(db, "entry", actor.id);

  const rendered = await renderMarkdown(input.body);
  const mentionTargets = await resolveMentionTargets(db, rendered.mentions, actor.id);

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(entries)
      .values({
        kind: input.kind,
        authorId: actor.id,
        spaceId,
        parentId: parent?.id ?? null,
        bodyHtml: rendered.html,
        ...rowFields(input),
      })
      .returning({ id: entries.id });

    if (screening.severity === "review") {
      // Hook: ambiguous text is published, but recorded so moderators can review it from the audit log.
      await audit(tx, actor.id, "entry.screen_review", { type: "entry", id: row.id }, { matches: screening.matches });
    }

    if (input.kind === "project") {
      // Owners watch their own projects by default.
      await tx.insert(projectWatches).values({ userId: actor.id, entryId: row.id }).onConflictDoNothing();
      if (input.agentRunId) await linkRunToEntry(tx, actor.id, input.agentRunId, row.id);
    }

    const notified = new Set<string>([actor.id]);
    for (const userId of mentionTargets) {
      notified.add(userId);
      await notify(tx, { userId, type: "mention", actorId: actor.id, entryId: row.id });
    }

    if (parent) {
      const watchers = await tx
        .select({ userId: projectWatches.userId })
        .from(projectWatches)
        .innerJoin(users, eq(users.id, projectWatches.userId))
        .where(and(eq(projectWatches.entryId, parent.id), eq(users.status, "active")));
      for (const { userId } of watchers) {
        if (notified.has(userId)) continue;
        if (await isBlockedEitherWay(tx, userId, actor.id)) continue;
        notified.add(userId);
        await notify(tx, {
          userId,
          type: "project_update",
          actorId: actor.id,
          entryId: row.id,
          data: { projectId: parent.id, projectTitle: parent.title },
        });
      }
    }
    return { id: row.id };
  });
}

// ------------------------------------------------------------------ update
export async function updateEntry(db: Db, actor: Actor, entryId: string, rawInput: unknown): Promise<{ id: string }> {
  const existing = await loadEntry(db, entryId);
  if (existing.authorId !== actor.id) throw new UserError("Only the author can edit this.", "forbidden");

  // The kind (and an update's parent) cannot change after publishing.
  const merged =
    rawInput && typeof rawInput === "object"
      ? { ...(rawInput as Record<string, unknown>), kind: existing.kind, ...(existing.kind === "update" ? { parentId: existing.parentId } : {}) }
      : rawInput;
  const input = parseEntryInput(merged);

  let spaceId = existing.spaceId;
  if (input.kind !== "update") spaceId = await requireSpace(db, input.spaceId, existing.spaceId);

  await requireOwnCover(db, actor.id, input);
  const screening = await screenEntryText(screenParts(input));
  await assertEntryLinks(db, actor, input);
  const rendered = await renderMarkdown(input.body);
  const previous = existing.bodyMd === input.body ? rendered : await renderMarkdown(existing.bodyMd);
  const added = rendered.mentions.filter((h) => !previous.mentions.includes(h));
  const mentionTargets = await resolveMentionTargets(db, added, actor.id);

  await db.transaction(async (tx) => {
    await tx
      .update(entries)
      .set({ spaceId, bodyHtml: rendered.html, editedAt: new Date(), ...rowFields(input) })
      .where(eq(entries.id, existing.id));
    if (existing.kind === "project" && spaceId !== existing.spaceId) {
      // Updates inherit their project's space.
      await tx.update(entries).set({ spaceId }).where(and(eq(entries.parentId, existing.id), eq(entries.kind, "update")));
    }
    if (screening.severity === "review") {
      await audit(tx, actor.id, "entry.screen_review", { type: "entry", id: existing.id }, { matches: screening.matches, edit: true });
    }
    for (const userId of mentionTargets) {
      await notify(tx, { userId, type: "mention", actorId: actor.id, entryId: existing.id });
    }
  });
  return { id: existing.id };
}

// ------------------------------------------------------------------ delete
/** Soft delete. The author or staff may delete. */
export async function deleteEntry(db: Db, actor: Actor, entryId: string) {
  const existing = await loadEntry(db, entryId);
  const byStaff = existing.authorId !== actor.id;
  if (byStaff && !isStaff(actor)) throw new UserError("Only the author can delete this.", "forbidden");
  if (byStaff) {
    const [author] = await db.select({ role: users.role }).from(users).where(eq(users.id, existing.authorId));
    assertCanModerateContent(actor, author?.role ?? "member");
  }
  await db.transaction(async (tx) => {
    await tx.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, existing.id));
    await audit(tx, actor.id, byStaff ? "entry.delete_staff" : "entry.delete", { type: "entry", id: existing.id }, { kind: existing.kind });
  });
}

// ------------------------------------------------------------------ collaborators
async function loadOwnedProject(db: DbOrTx, actor: Actor, projectId: string) {
  const project = await loadEntry(db, projectId);
  if (project.kind !== "project") throw new UserError("Collaborators can only be added to projects.", "invalid");
  if (project.authorId !== actor.id) throw new UserError("Only the project owner can manage collaborators.", "forbidden");
  return project;
}

export async function addCollaborator(db: Db, actor: Actor, projectId: string, handle: string) {
  const project = await loadOwnedProject(db, actor, projectId);
  const clean = handle.trim().replace(/^@/, "").toLowerCase();
  const [target] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.handle, clean), eq(users.status, "active")))
    .limit(1);
  if (!target || (await isBlockedEitherWay(db, actor.id, target.id))) {
    throw new UserError("No active member has that handle.", "not_found");
  }
  if (target.id === actor.id) throw new UserError("You already own this project.", "invalid");

  const current = await db.select({ u: entryCollaborators.userId }).from(entryCollaborators).where(eq(entryCollaborators.entryId, project.id));
  if (current.some((c) => c.u === target.id)) throw new UserError("They are already a collaborator.", "duplicate");
  if (current.length >= MAX_COLLABORATORS) throw new UserError(`A project can have up to ${MAX_COLLABORATORS} collaborators.`, "limit");

  await db.transaction(async (tx) => {
    await tx.insert(entryCollaborators).values({ entryId: project.id, userId: target.id, addedById: actor.id });
    await tx.insert(projectWatches).values({ userId: target.id, entryId: project.id }).onConflictDoNothing();
    await notify(tx, { userId: target.id, type: "collaborator_added", actorId: actor.id, entryId: project.id });
  });
  return { userId: target.id };
}

/** The owner removes a collaborator; a collaborator may also remove themself. */
export async function removeCollaborator(db: Db, actor: Actor, projectId: string, userId: string) {
  const project = await loadEntry(db, projectId);
  if (project.kind !== "project") throw new UserError("This is not a project.", "invalid");
  if (project.authorId !== actor.id && userId !== actor.id) {
    throw new UserError("Only the project owner can manage collaborators.", "forbidden");
  }
  await db.delete(entryCollaborators).where(and(eq(entryCollaborators.entryId, project.id), eq(entryCollaborators.userId, userId)));
}

// ------------------------------------------------------------------ accepted answer
/** The author of an ask accepts (or clears, with commentId = null) an answer. */
export async function acceptAnswer(db: Db, actor: Actor, entryId: string, commentId: string | null) {
  const entry = await loadEntry(db, entryId);
  if (entry.kind !== "ask") throw new UserError("Only questions can have an accepted answer.", "invalid");
  if (entry.authorId !== actor.id) throw new UserError("Only the author of the question can accept an answer.", "forbidden");

  if (commentId === null) {
    await db.update(entries).set({ acceptedCommentId: null }).where(eq(entries.id, entry.id));
    return;
  }
  const [comment] = await db
    .select({ id: comments.id, authorId: comments.authorId })
    .from(comments)
    .where(and(eq(comments.id, commentId), eq(comments.entryId, entry.id), isNull(comments.deletedAt), isNull(comments.hiddenAt)))
    .limit(1);
  if (!comment) throw new UserError("That comment is no longer available.", "not_found");
  if (comment.authorId === actor.id) throw new UserError("You can’t accept your own comment as the answer.", "invalid");

  await db.transaction(async (tx) => {
    await tx.update(entries).set({ acceptedCommentId: comment.id }).where(eq(entries.id, entry.id));
    if (entry.acceptedCommentId !== comment.id) {
      await notify(tx, { userId: comment.authorId, type: "answer_accepted", actorId: actor.id, entryId: entry.id, commentId: comment.id });
    }
  });
}

// ------------------------------------------------------------------ reads used by pages
/** Entries whose body links to /e/<id> (backlinks). Visible, not deleted/hidden, newest first. */
export async function findBacklinkIds(db: DbOrTx, entryId: string, limit = 8): Promise<string[]> {
  const rows = await db
    .select({ id: entries.id })
    .from(entries)
    .innerJoin(users, eq(users.id, entries.authorId))
    .where(
      and(
        ne(entries.id, entryId),
        isNull(entries.deletedAt),
        isNull(entries.hiddenAt),
        eq(users.status, "active"),
        // linked_entry_ids holds every /e/<uuid> in the body (see pn_entry_links in drizzle/0006), so this indexed
        // containment test finds the same entries as `body_md ilike '%/e/<id>%'` without scanning every body.
        sql`${entries.linkedEntryIds} @> array[${entryId}::uuid]`,
      ),
    )
    .orderBy(sql`${entries.publishedAt} desc`)
    .limit(limit);
  return rows.map((r) => r.id);
}

export async function collaboratorIds(db: DbOrTx, projectId: string): Promise<string[]> {
  const rows = await db.select({ id: entryCollaborators.userId }).from(entryCollaborators).where(eq(entryCollaborators.entryId, projectId));
  return rows.map((r) => r.id);
}
