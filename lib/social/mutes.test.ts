import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { entries, follows, notifications, spaces, tagFollows, users } from "@/lib/db/schema";
import { discoverFeed, followingFeed, getFollowStats, profileFeed, recentMembers, savedFeed, searchEntries, searchTags, spaceFeed, tagFeed, type FeedViewer } from "@/lib/feed/queries";
import { notify } from "@/lib/notify";
import { listNotifications, unreadCount } from "@/lib/notifications/queries";
import { bookmarks } from "@/lib/db/schema";
import { hasMutedMember, hasMutedTag, listMuted, muteMember, muteTag, unmuteMember, unmuteTag } from "./mutes";
import { followTag, isFollowingTag, listFollowedTags, unfollowTag } from "./tags";

let db: Db;
let n = 0;
let spaceId: string;

async function member(name: string, over: Partial<typeof users.$inferInsert> = {}) {
  n += 1;
  const handle = `${name.toLowerCase()}${n}`;
  const [u] = await db
    .insert(users)
    .values({ email: `${handle}@example.org`, handle, legalName: name, status: "active", activatedAt: new Date(Date.now() - n * 1000), ...over })
    .returning();
  return u;
}
const as = (u: { id: string }, staff = false): FeedViewer => ({ id: u.id, staff });

async function entry(authorId: string, over: Partial<typeof entries.$inferInsert> = {}) {
  n += 1;
  const [e] = await db
    .insert(entries)
    .values({ kind: "note", authorId, spaceId, bodyMd: `Gardening note ${n}`, tags: ["garden"], publishedAt: new Date(Date.now() - n * 1000), ...over })
    .returning();
  return e;
}
const ids = (page: { cards: { id: string }[] }) => page.cards.map((c) => c.id);

beforeAll(async () => {
  db = await createTestDb();
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning();
  spaceId = s.id;
});

describe("muting members", () => {
  it("mutes idempotently, rejects self, and unmutes", async () => {
    const a = await member("Ada");
    const b = await member("Bo");
    await muteMember(db, a.id, b.id);
    await muteMember(db, a.id, b.id);
    expect(await hasMutedMember(db, a.id, b.id)).toBe(true);
    expect(await hasMutedMember(db, b.id, a.id)).toBe(false);
    await expect(muteMember(db, a.id, a.id)).rejects.toMatchObject({ code: "invalid" });
    await expect(muteMember(db, a.id, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ code: "not_found" });
    await unmuteMember(db, a.id, b.id);
    expect(await hasMutedMember(db, a.id, b.id)).toBe(false);
  });

  it("hides a muted member from following, discover, space, tag and search, but not from their own profile or saved", async () => {
    const viewer = await member("Vera");
    const muted = await member("Mute");
    const other = await member("Other");
    await db.insert(follows).values([
      { followerId: viewer.id, followeeId: muted.id },
      { followerId: viewer.id, followeeId: other.id },
    ]);
    const m1 = await entry(muted.id, { bodyMd: "mutedword content", tags: ["zeta"] });
    const o1 = await entry(other.id, { bodyMd: "mutedword other", tags: ["zeta"] });
    await db.insert(bookmarks).values({ userId: viewer.id, entryId: m1.id });
    await muteMember(db, viewer.id, muted.id);
    const v = as(viewer);

    expect(ids(await followingFeed(db, v))).toEqual(expect.arrayContaining([o1.id]));
    expect(ids(await followingFeed(db, v))).not.toContain(m1.id);
    expect(ids(await discoverFeed(db, v))).not.toContain(m1.id);
    expect(ids(await discoverFeed(db, v))).toContain(o1.id);
    expect(ids(await spaceFeed(db, v, spaceId))).not.toContain(m1.id);
    expect(ids(await tagFeed(db, v, "zeta"))).toEqual([o1.id]);
    expect(ids(await searchEntries(db, v, "mutedword"))).toEqual([o1.id]);
    // Muting is not blocking: their profile and saved items still show them.
    expect(ids(await profileFeed(db, v, muted.id))).toContain(m1.id);
    expect(ids(await savedFeed(db, v))).toContain(m1.id);
    // Others are unaffected.
    expect(ids(await spaceFeed(db, as(other), spaceId))).toContain(m1.id);
  });

  it("never hides the viewer's own entries", async () => {
    const viewer = await member("Vera");
    const mine = await entry(viewer.id, { tags: ["selfmuted"] });
    await muteTag(db, viewer.id, "selfmuted");
    expect(ids(await spaceFeed(db, as(viewer), spaceId))).toContain(mine.id);
  });

  it("drops muted members from recent members and the muted list reflects who is still here", async () => {
    const viewer = await member("Vera");
    const muted = await member("Newish");
    expect((await recentMembers(db, as(viewer), 50)).map((m) => m.id)).toContain(muted.id);
    await muteMember(db, viewer.id, muted.id);
    expect((await recentMembers(db, as(viewer), 50)).map((m) => m.id)).not.toContain(muted.id);
    expect((await listMuted(db, viewer.id)).members.map((m) => m.id)).toEqual([muted.id]);
  });
});

describe("muting tags", () => {
  it("hides muted tags in lists and profile feeds of others, but not on the tag page itself", async () => {
    const viewer = await member("Vera");
    const author = await member("Auth");
    const noisy = await entry(author.id, { tags: ["crypto", "systems"] });
    const fine = await entry(author.id, { tags: ["systems"] });
    expect(await muteTag(db, viewer.id, "  #Crypto ")).toBe("crypto");
    expect(await hasMutedTag(db, viewer.id, "crypto")).toBe(true);
    const v = as(viewer);
    expect(ids(await spaceFeed(db, v, spaceId))).not.toContain(noisy.id);
    expect(ids(await spaceFeed(db, v, spaceId))).toContain(fine.id);
    expect(ids(await profileFeed(db, v, author.id))).not.toContain(noisy.id);
    expect(ids(await discoverFeed(db, v))).not.toContain(noisy.id);
    expect(ids(await tagFeed(db, v, "crypto"))).toEqual([noisy.id]);
    await unmuteTag(db, viewer.id, "crypto");
    expect(ids(await spaceFeed(db, v, spaceId))).toContain(noisy.id);
  });

  it("validates tags", async () => {
    const a = await member("Ada");
    await expect(muteTag(db, a.id, "")).rejects.toMatchObject({ code: "invalid" });
    await expect(muteTag(db, a.id, "x".repeat(40))).rejects.toMatchObject({ code: "invalid" });
    await expect(muteTag(db, a.id, "bad!tag")).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("following tags", () => {
  it("follows and unfollows idempotently, and following a muted tag unmutes it (and vice versa)", async () => {
    const a = await member("Ada");
    await followTag(db, a.id, "Rust");
    await followTag(db, a.id, "rust");
    expect(await listFollowedTags(db, a.id)).toEqual(["rust"]);
    expect(await isFollowingTag(db, a.id, "rust")).toBe(true);
    await muteTag(db, a.id, "rust");
    expect(await isFollowingTag(db, a.id, "rust")).toBe(false);
    await followTag(db, a.id, "rust");
    expect(await hasMutedTag(db, a.id, "rust")).toBe(false);
    await unfollowTag(db, a.id, "rust");
    expect(await listFollowedTags(db, a.id)).toEqual([]);
  });

  it("puts entries carrying followed tags into Following, and counts them in the follow stats", async () => {
    const viewer = await member("Vera");
    const stranger = await member("Stranger");
    const tagged = await entry(stranger.id, { tags: ["tidal", "physics"] });
    const untagged = await entry(stranger.id, { tags: ["other"] });
    expect(ids(await followingFeed(db, as(viewer)))).not.toContain(tagged.id);
    await followTag(db, viewer.id, "tidal");
    const page = ids(await followingFeed(db, as(viewer)));
    expect(page).toContain(tagged.id);
    expect(page).not.toContain(untagged.id);
    expect(await getFollowStats(db, viewer.id)).toMatchObject({ tags: 1 });
    // The mute still wins when a member is both muted and carries a followed tag.
    await muteMember(db, viewer.id, stranger.id);
    expect(ids(await followingFeed(db, as(viewer)))).not.toContain(tagged.id);
  });

  it("caps followed tags", async () => {
    const a = await member("Ada");
    await db.insert(tagFollows).values(Array.from({ length: 50 }, (_, i) => ({ userId: a.id, tag: `t${i}` })));
    await expect(followTag(db, a.id, "one-more")).rejects.toMatchObject({ code: "limit" });
    await expect(followTag(db, a.id, "t3")).resolves.toBe("t3");
  });
});

describe("tag search", () => {
  it("finds tags by prefix then substring with visible counts", async () => {
    const viewer = await member("Vera");
    const author = await member("Auth");
    await entry(author.id, { tags: ["robotics"] });
    await entry(author.id, { tags: ["robotics", "robot-arms"] });
    await entry(author.id, { tags: ["microrobotics"] });
    await entry(author.id, { tags: ["robotics"], hiddenAt: new Date() });
    const found = await searchTags(db, as(viewer), "#Robot");
    expect(found.map((t) => t.tag)).toEqual(["robotics", "robot-arms", "microrobotics"]);
    expect(found[0].count).toBe(2);
    expect(await searchTags(db, as(viewer), "%")).toEqual([]);
  });
});

describe("notifications and mutes", () => {
  it("does not create notifications from a muted member and hides earlier ones", async () => {
    const viewer = await member("Vera");
    const noisy = await member("Noisy");
    const fine = await member("Fine");
    await notify(db, { userId: viewer.id, type: "follow", actorId: noisy.id });
    await notify(db, { userId: viewer.id, type: "follow", actorId: fine.id });
    expect(await unreadCount(db, viewer.id)).toBe(2);

    await muteMember(db, viewer.id, noisy.id);
    expect(await unreadCount(db, viewer.id)).toBe(1);
    const list = await listNotifications(db, viewer.id);
    expect(list.items.map((i) => i.actor?.id)).toEqual([fine.id]);

    await notify(db, { userId: viewer.id, type: "comment", actorId: noisy.id });
    const rows = await db.select().from(notifications).where(eq(notifications.userId, viewer.id));
    expect(rows).toHaveLength(2);

    await unmuteMember(db, viewer.id, noisy.id);
    expect(await unreadCount(db, viewer.id)).toBe(2);
  });

  it("still delivers notifications without an actor", async () => {
    const viewer = await member("Vera");
    await muteMember(db, viewer.id, (await member("Someone")).id);
    await notify(db, { userId: viewer.id, type: "moderation", data: { message: "Reviewed" } });
    expect(await unreadCount(db, viewer.id)).toBe(1);
  });
});
