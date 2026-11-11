import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { mutes, tagFollows } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { normalizeTag } from "@/lib/entries/validation";

export const MAX_FOLLOWED_TAGS = 50;

/** Normalize and validate a tag the way entries store them (lowercase letters, numbers, hyphens, up to 32). */
export function parseTag(raw: string): string {
  const tag = normalizeTag(raw ?? "");
  if (!tag || tag.length > 32 || !/^[a-z0-9-]+$/.test(tag)) throw new UserError("That is not a valid tag.", "invalid");
  return tag;
}

/** Follow a tag so its entries appear in Following. Idempotent. Following a tag also unmutes it. */
export async function followTag(db: DbOrTx, viewerId: string, rawTag: string) {
  const tag = parseTag(rawTag);
  const current = await db.select({ t: tagFollows.tag }).from(tagFollows).where(eq(tagFollows.userId, viewerId));
  if (current.length >= MAX_FOLLOWED_TAGS && !current.some((c) => c.t === tag)) {
    throw new UserError(`You can follow up to ${MAX_FOLLOWED_TAGS} tags. Unfollow one first.`, "limit");
  }
  await db.insert(tagFollows).values({ userId: viewerId, tag }).onConflictDoNothing();
  await db.delete(mutes).where(and(eq(mutes.userId, viewerId), eq(mutes.targetType, "tag"), eq(mutes.target, tag)));
  return tag;
}

export async function unfollowTag(db: DbOrTx, viewerId: string, rawTag: string) {
  const tag = parseTag(rawTag);
  await db.delete(tagFollows).where(and(eq(tagFollows.userId, viewerId), eq(tagFollows.tag, tag)));
  return tag;
}

export async function isFollowingTag(db: DbOrTx, viewerId: string, rawTag: string) {
  const tag = parseTag(rawTag);
  const [row] = await db
    .select({ t: tagFollows.tag })
    .from(tagFollows)
    .where(and(eq(tagFollows.userId, viewerId), eq(tagFollows.tag, tag)))
    .limit(1);
  return Boolean(row);
}

export async function listFollowedTags(db: DbOrTx, viewerId: string): Promise<string[]> {
  const rows = await db
    .select({ t: tagFollows.tag })
    .from(tagFollows)
    .where(eq(tagFollows.userId, viewerId))
    .orderBy(desc(tagFollows.createdAt), asc(tagFollows.tag));
  return rows.map((r) => r.t);
}

export async function countFollowedTags(db: DbOrTx, viewerId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(tagFollows)
    .where(eq(tagFollows.userId, viewerId));
  return row?.n ?? 0;
}
