import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { comments, entries, users } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { isStaff } from "@/lib/auth/viewer";
import { assertCanModerateContent } from "@/lib/moderation/authz";
import { UserError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { rateLimit } from "@/lib/rate-limit";
import { renderMarkdown } from "@/lib/markdown";
import { screenText } from "@/lib/identity/screening";
import { isBlockedEitherWay, resolveMentionTargets } from "@/lib/entries/mentions";
import { assertCommentNotSpam } from "@/lib/entries/spam";
import { COMMENT_EDIT_WINDOW_MS, FieldError, MAX_COMMENT_DEPTH, commentInput, fieldErrors } from "@/lib/entries/validation";
import type { Actor } from "@/lib/entries/service";

function parseBody(raw: unknown): string {
  const parsed = commentInput.safeParse({ body: raw });
  if (!parsed.success) {
    const fields = fieldErrors(parsed.error);
    throw new FieldError(Object.values(fields)[0] ?? "Check your comment.", fields);
  }
  return parsed.data.body;
}

async function screenBody(body: string) {
  const result = await screenText(body);
  if (result.severity === "severe") {
    throw new UserError("This can’t be posted because it may break the community guidelines. Edit it and try again.", "screened");
  }
  return result;
}

/** Post a comment or a reply. Replies nest to three levels (depth 0, 1, 2). */
export async function createComment(
  db: Db,
  actor: Actor,
  input: { entryId: string; parentId?: string | null; body: string },
): Promise<{ id: string }> {
  const body = parseBody(input.body);

  const [entry] = await db
    .select({ id: entries.id, authorId: entries.authorId, hiddenAt: entries.hiddenAt })
    .from(entries)
    .where(and(eq(entries.id, input.entryId), isNull(entries.deletedAt)))
    .limit(1);
  if (!entry || (entry.hiddenAt && !isStaff(actor) && entry.authorId !== actor.id)) {
    throw new UserError("This entry is no longer available.", "not_found");
  }
  if (await isBlockedEitherWay(db, actor.id, entry.authorId)) {
    throw new UserError("You can’t comment on this entry.", "forbidden");
  }

  let depth = 0;
  let parent: { id: string; authorId: string } | null = null;
  if (input.parentId) {
    const [p] = await db
      .select({ id: comments.id, authorId: comments.authorId, depth: comments.depth })
      .from(comments)
      .where(and(eq(comments.id, input.parentId), eq(comments.entryId, entry.id), isNull(comments.deletedAt)))
      .limit(1);
    if (!p) throw new UserError("The comment you are replying to is no longer available.", "not_found");
    if (p.depth >= MAX_COMMENT_DEPTH) {
      throw new UserError("Threads go three levels deep. Reply to the comment above instead.", "depth");
    }
    depth = p.depth + 1;
    parent = p;
    if (await isBlockedEitherWay(db, actor.id, p.authorId)) throw new UserError("You can’t reply to this comment.", "forbidden");
  }

  const screening = await screenBody(body);
  await assertCommentNotSpam(db, actor, entry.id, body);
  await rateLimit(db, "comment", actor.id);

  const rendered = await renderMarkdown(body);
  const mentionTargets = await resolveMentionTargets(db, rendered.mentions, actor.id);

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(comments)
      .values({ entryId: entry.id, authorId: actor.id, parentId: parent?.id ?? null, depth, bodyMd: body, bodyHtml: rendered.html })
      .returning({ id: comments.id });
    await tx.update(entries).set({ commentCount: sql`${entries.commentCount} + 1` }).where(eq(entries.id, entry.id));

    if (screening.severity === "review") {
      // Hook: ambiguous text is posted, but recorded so moderators can review it from the audit log.
      await audit(tx, actor.id, "comment.screen_review", { type: "comment", id: row.id }, { matches: screening.matches });
    }

    const ref = { actorId: actor.id, entryId: entry.id, commentId: row.id };
    const notified = new Set<string>([actor.id]);
    if (parent && !notified.has(parent.authorId)) {
      notified.add(parent.authorId);
      await notify(tx, { userId: parent.authorId, type: "reply", ...ref });
    }
    if (!notified.has(entry.authorId)) {
      notified.add(entry.authorId);
      await notify(tx, { userId: entry.authorId, type: "comment", ...ref });
    }
    for (const userId of mentionTargets) {
      if (notified.has(userId)) continue;
      notified.add(userId);
      await notify(tx, { userId, type: "mention", ...ref });
    }
    return { id: row.id };
  });
}

/** Authors can edit for 15 minutes. After that the comment stands as written. */
export async function editComment(db: Db, actor: Actor, commentId: string, rawBody: string, now = new Date()) {
  const body = parseBody(rawBody);
  const [existing] = await db.select().from(comments).where(and(eq(comments.id, commentId), isNull(comments.deletedAt))).limit(1);
  if (!existing) throw new UserError("This comment is no longer available.", "not_found");
  if (existing.authorId !== actor.id) throw new UserError("Only the author can edit this comment.", "forbidden");
  if (now.getTime() - existing.createdAt.getTime() > COMMENT_EDIT_WINDOW_MS) {
    throw new UserError("Comments can be edited for 15 minutes after posting.", "edit_window");
  }
  if (body === existing.bodyMd) return { id: existing.id };

  const screening = await screenBody(body);
  const rendered = await renderMarkdown(body);
  const previous = await renderMarkdown(existing.bodyMd);
  const added = rendered.mentions.filter((h) => !previous.mentions.includes(h));
  const targets = await resolveMentionTargets(db, added, actor.id);

  await db.transaction(async (tx) => {
    await tx.update(comments).set({ bodyMd: body, bodyHtml: rendered.html, editedAt: now }).where(eq(comments.id, existing.id));
    if (screening.severity === "review") {
      await audit(tx, actor.id, "comment.screen_review", { type: "comment", id: existing.id }, { matches: screening.matches, edit: true });
    }
    for (const userId of targets) {
      await notify(tx, { userId, type: "mention", actorId: actor.id, entryId: existing.entryId, commentId: existing.id });
    }
  });
  return { id: existing.id };
}

/** Soft delete by the author or staff. Keeps the row so threads stay intact. */
export async function deleteComment(db: Db, actor: Actor, commentId: string) {
  const [existing] = await db.select().from(comments).where(and(eq(comments.id, commentId), isNull(comments.deletedAt))).limit(1);
  if (!existing) throw new UserError("This comment is no longer available.", "not_found");
  const byStaff = existing.authorId !== actor.id;
  if (byStaff && !isStaff(actor)) throw new UserError("Only the author can delete this comment.", "forbidden");
  if (byStaff) {
    const [author] = await db.select({ role: users.role }).from(users).where(eq(users.id, existing.authorId));
    assertCanModerateContent(actor, author?.role ?? "member");
  }

  await db.transaction(async (tx) => {
    await tx.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, existing.id));
    await tx
      .update(entries)
      .set({ commentCount: sql`greatest(${entries.commentCount} - 1, 0)` })
      .where(eq(entries.id, existing.entryId));
    // A deleted answer can no longer be the accepted one.
    await tx.update(entries).set({ acceptedCommentId: null }).where(and(eq(entries.id, existing.entryId), eq(entries.acceptedCommentId, existing.id)));
    if (byStaff) await audit(tx, actor.id, "comment.delete_staff", { type: "comment", id: existing.id });
  });
}
