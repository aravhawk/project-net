import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { mutes, tagFollows, users } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import { parseTag } from "./tags";

/**
 * Muting is private and gentle: the muted side is never told, and nothing is removed from them. Muted members and
 * tags disappear from the muter's lists (Following, Discover, spaces, tag pages, search) and the muter stops getting
 * notifications from muted members. Direct links to an entry or profile still work. It is not blocking.
 */

export const MAX_MUTED_TAGS = 100;
export const MAX_MUTED_MEMBERS = 500;

/** Mute a member. Idempotent. */
export async function muteMember(db: DbOrTx, viewerId: string, targetId: string) {
  if (viewerId === targetId) throw new UserError("You can’t mute yourself.", "invalid");
  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
  if (!target) throw new UserError("This member isn’t available.", "not_found");
  const current = await db
    .select({ t: mutes.target })
    .from(mutes)
    .where(and(eq(mutes.userId, viewerId), eq(mutes.targetType, "user")));
  if (current.length >= MAX_MUTED_MEMBERS && !current.some((m) => m.t === targetId)) {
    throw new UserError("You have muted as many members as the network allows. Unmute someone first.", "limit");
  }
  await db.insert(mutes).values({ userId: viewerId, targetType: "user", target: targetId }).onConflictDoNothing();
}

export async function unmuteMember(db: DbOrTx, viewerId: string, targetId: string) {
  await db.delete(mutes).where(and(eq(mutes.userId, viewerId), eq(mutes.targetType, "user"), eq(mutes.target, targetId)));
}

export async function hasMutedMember(db: DbOrTx, viewerId: string, targetId: string) {
  const [row] = await db
    .select({ t: mutes.target })
    .from(mutes)
    .where(and(eq(mutes.userId, viewerId), eq(mutes.targetType, "user"), eq(mutes.target, targetId)))
    .limit(1);
  return Boolean(row);
}

/** Mute a tag. Idempotent. Muting a tag also stops following it. */
export async function muteTag(db: DbOrTx, viewerId: string, rawTag: string) {
  const tag = parseTag(rawTag);
  const current = await db
    .select({ t: mutes.target })
    .from(mutes)
    .where(and(eq(mutes.userId, viewerId), eq(mutes.targetType, "tag")));
  if (current.length >= MAX_MUTED_TAGS && !current.some((m) => m.t === tag)) {
    throw new UserError(`You can mute up to ${MAX_MUTED_TAGS} tags. Unmute one first.`, "limit");
  }
  await db.insert(mutes).values({ userId: viewerId, targetType: "tag", target: tag }).onConflictDoNothing();
  await db.delete(tagFollows).where(and(eq(tagFollows.userId, viewerId), eq(tagFollows.tag, tag)));
  return tag;
}

export async function unmuteTag(db: DbOrTx, viewerId: string, rawTag: string) {
  const tag = parseTag(rawTag);
  await db.delete(mutes).where(and(eq(mutes.userId, viewerId), eq(mutes.targetType, "tag"), eq(mutes.target, tag)));
  return tag;
}

export async function hasMutedTag(db: DbOrTx, viewerId: string, rawTag: string) {
  const tag = parseTag(rawTag);
  const [row] = await db
    .select({ t: mutes.target })
    .from(mutes)
    .where(and(eq(mutes.userId, viewerId), eq(mutes.targetType, "tag"), eq(mutes.target, tag)))
    .limit(1);
  return Boolean(row);
}

export type MutedLists = { members: MemberRef[]; tags: string[] };

/** Everything the viewer has muted, for Settings. Members who left the network are dropped from the list. */
export async function listMuted(db: DbOrTx, viewerId: string): Promise<MutedLists> {
  const rows = await db
    .select({ type: mutes.targetType, target: mutes.target })
    .from(mutes)
    .where(eq(mutes.userId, viewerId))
    .orderBy(desc(mutes.createdAt), asc(mutes.target));
  const memberIds = rows.filter((r) => r.type === "user").map((r) => r.target);
  const refs = await loadMemberRefs(db, memberIds);
  return {
    members: memberIds.map((id) => refs.get(id)).filter((m): m is MemberRef => Boolean(m)),
    tags: rows.filter((r) => r.type === "tag").map((r) => r.target),
  };
}
