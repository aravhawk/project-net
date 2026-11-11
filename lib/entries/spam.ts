import "server-only";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { comments, entries, users } from "@/lib/db/schema";
import { APP_URL } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { isStaff } from "@/lib/auth/viewer";
import type { Actor } from "./service";
import type { EntryInput } from "./validation";

/**
 * Spam heuristics (SPEC 5): link limits while a member is new, and duplicate content. They are deliberately
 * mild and always explain themselves, because the people they catch are mostly new members writing in good faith.
 */

export const NEW_MEMBER_DAYS = 7;
export const NEW_MEMBER_ENTRY_LINKS = 3;
export const NEW_MEMBER_COMMENT_LINKS = 2;
export const DUPLICATE_ENTRY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const REPEAT_COMMENT_WINDOW_MS = 10 * 60 * 1000;

let ownHost: string | null = null;
function appHost() {
  if (ownHost === null) {
    try {
      ownHost = new URL(APP_URL).hostname.toLowerCase();
    } catch {
      ownHost = "";
    }
  }
  return ownHost;
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()\[\]"'`]+/gi;

function canonicalUrl(raw: string) {
  const trimmed = raw.replace(/[.,;:!?]+$/, "");
  try {
    const u = new URL(/^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed);
    return { host: u.hostname.toLowerCase().replace(/^www\./, ""), key: `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname}${u.search}`.replace(/\/$/, "") };
  } catch {
    return null;
  }
}

/** Distinct external links in some markdown. Code is ignored (it does not render as links); links to this site are not external. */
export function externalLinks(...texts: Array<string | null | undefined>): string[] {
  const found = new Set<string>();
  const own = appHost();
  for (const text of texts) {
    if (!text) continue;
    const plain = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
    for (const match of plain.match(URL_RE) ?? []) {
      const c = canonicalUrl(match);
      if (!c) continue;
      if (own && (c.host === own || c.host === own.replace(/^www\./, ""))) continue;
      found.add(c.key);
    }
  }
  return [...found];
}

/** Lowercase, Unicode-normalized, punctuation and whitespace collapsed: "Hello,  World!" equals "hello world". */
export function normalizeForDuplicate(...parts: Array<string | null | undefined>) {
  return parts
    .filter(Boolean)
    .join(" ")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Members in their first week, other than staff. Members without an activation date are treated as established. */
export async function isNewMember(db: DbOrTx, actor: Actor, now = new Date()) {
  if (isStaff(actor)) return false;
  const [row] = await db.select({ at: users.activatedAt }).from(users).where(eq(users.id, actor.id)).limit(1);
  if (!row?.at) return false;
  return now.getTime() - row.at.getTime() < NEW_MEMBER_DAYS * 24 * 60 * 60 * 1000;
}

function entryTexts(input: EntryInput): Array<string | null> {
  const links = "links" in input ? input.links.map((l) => l.url) : [];
  return [input.body, "summary" in input ? input.summary : null, ...links];
}

/** New members: at most 3 external links per entry (body, summary and link fields together). Applies to edits too. */
export async function assertEntryLinks(db: DbOrTx, actor: Actor, input: EntryInput, now = new Date()) {
  if (!(await isNewMember(db, actor, now))) return;
  if (externalLinks(...entryTexts(input)).length > NEW_MEMBER_ENTRY_LINKS) {
    throw new UserError(
      `During your first week an entry can include up to ${NEW_MEMBER_ENTRY_LINKS} links. Remove a link or move it to a comment later.`,
      "link_limit",
    );
  }
}

/** Throws a calm UserError when a new entry looks like spam: too many links for a new member, or a repeat of a recent entry. */
export async function assertEntryNotSpam(db: DbOrTx, actor: Actor, input: EntryInput, now = new Date()) {
  await assertEntryLinks(db, actor, input, now);

  const title = "title" in input ? input.title : null;
  const fingerprint = normalizeForDuplicate(title, input.body);
  if (!fingerprint) return;
  const recent = await db
    .select({ title: entries.title, body: entries.bodyMd })
    .from(entries)
    .where(
      and(
        eq(entries.authorId, actor.id),
        isNull(entries.deletedAt),
        gt(entries.createdAt, new Date(now.getTime() - DUPLICATE_ENTRY_WINDOW_MS)),
      ),
    )
    .orderBy(desc(entries.createdAt))
    .limit(100);
  if (recent.some((r) => normalizeForDuplicate(r.title, r.body) === fingerprint)) {
    throw new UserError("You published this already in the last 24 hours. Edit the original instead of posting it again.", "duplicate");
  }
}

/** Throws a calm UserError when the comment looks like spam. */
export async function assertCommentNotSpam(db: DbOrTx, actor: Actor, entryId: string, body: string, now = new Date()) {
  if (await isNewMember(db, actor, now)) {
    if (externalLinks(body).length > NEW_MEMBER_COMMENT_LINKS) {
      throw new UserError(
        `During your first week a comment can include up to ${NEW_MEMBER_COMMENT_LINKS} links. Remove a link and try again.`,
        "link_limit",
      );
    }
  }
  const fingerprint = normalizeForDuplicate(body);
  if (!fingerprint) return;
  const [previous] = await db
    .select({ body: comments.bodyMd })
    .from(comments)
    .where(
      and(
        eq(comments.authorId, actor.id),
        eq(comments.entryId, entryId),
        isNull(comments.deletedAt),
        gt(comments.createdAt, new Date(now.getTime() - REPEAT_COMMENT_WINDOW_MS)),
      ),
    )
    .orderBy(desc(comments.createdAt))
    .limit(1);
  if (previous && normalizeForDuplicate(previous.body) === fingerprint) {
    throw new UserError("You just posted this exact comment. Edit the first one, or wait a few minutes before repeating it.", "duplicate");
  }
}
