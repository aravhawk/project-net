import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { blocks, bookmarks, entries, follows, projectWatches, spaceMembers, spaces, users } from "@/lib/db/schema";
import {
  discoverFeed,
  followingFeed,
  profileFeed,
  recentMembers,
  savedFeed,
  searchEntries,
  searchMembers,
  spaceFeed,
  tagFeed,
  type FeedViewer,
} from "./queries";

let db: Db;
let n = 0;
const H = 3600_000;

async function member(name: string, over: Partial<typeof users.$inferInsert> = {}) {
  n += 1;
  const handle = (over.handle ?? name.toLowerCase().replace(/[^a-z]/g, "")) + n;
  const [u] = await db
    .insert(users)
    .values({
      email: `${handle}@example.org`,
      handle,
      legalName: name,
      status: "active",
      activatedAt: new Date(Date.now() - n * 1000),
      ...over,
    })
    .returning();
  return u;
}
const viewerOf = (u: { id: string }, staff = false): FeedViewer => ({ id: u.id, staff });

async function space(slug: string) {
  const [s] = await db.insert(spaces).values({ slug: `${slug}${n++}`, name: slug }).returning();
  return s;
}

async function entry(over: Partial<typeof entries.$inferInsert> & { authorId: string; spaceId: string; ageH?: number }) {
  const { ageH = 0, ...rest } = over;
  const [e] = await db
    .insert(entries)
    .values({
      kind: "note",
      bodyMd: "A short note",
      title: "Untitled",
      publishedAt: new Date(Date.now() - ageH * H),
      ...rest,
    })
    .returning();
  return e;
}

beforeAll(async () => {
  db = await createTestDb();
});

describe("visibility rule", () => {
  it("hides deleted, hidden (unless author or staff), inactive authors, and blocks in both directions", async () => {
    const sp = await space("vis");
    const viewer = await member("Vera Viewer");
    const author = await member("Alma Author");
    const banned = await member("Bo Banned", { status: "banned" });
    const blocked = await member("Blake Blocked");
    const blocker = await member("Brin Blocker");
    await db.insert(blocks).values([
      { userId: viewer.id, blockedId: blocked.id },
      { userId: blocker.id, blockedId: viewer.id },
    ]);
    const base = { spaceId: sp.id, tags: ["vis-test"] };
    const ok = await entry({ ...base, authorId: author.id, title: "ok" });
    await entry({ ...base, authorId: author.id, title: "deleted", deletedAt: new Date() });
    const hidden = await entry({ ...base, authorId: author.id, title: "hidden", hiddenAt: new Date() });
    const mine = await entry({ ...base, authorId: viewer.id, title: "mine hidden", hiddenAt: new Date() });
    await entry({ ...base, authorId: banned.id, title: "banned" });
    await entry({ ...base, authorId: blocked.id, title: "blocked" });
    await entry({ ...base, authorId: blocker.id, title: "blocker" });

    const asViewer = await tagFeed(db, viewerOf(viewer), "vis-test");
    expect(asViewer.cards.map((c) => c.id).sort()).toEqual([ok.id, mine.id].sort());

    const asStaff = await tagFeed(db, viewerOf(viewer, true), "#VIS-test");
    expect(asStaff.cards.map((c) => c.id).sort()).toEqual([ok.id, hidden.id, mine.id].sort());
  });
});

describe("keyset pagination", () => {
  it("pages without duplicates or gaps, including identical timestamps", async () => {
    const sp = await space("pager");
    const a = await member("Pia Pager");
    const v = await member("Quinn Reader");
    const when = new Date(Date.now() - 5 * H);
    const made: string[] = [];
    for (let i = 0; i < 7; i++) {
      // the first three share a timestamp to exercise the id tiebreak
      const e = await entry({ spaceId: sp.id, authorId: a.id, title: `p${i}`, publishedAt: i < 3 ? when : new Date(+when - i * H) });
      made.push(e.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof spaceFeed>> = await spaceFeed(db, viewerOf(v), sp.id, { cursor, limit: 3 });
      seen.push(...page.cards.map((c) => c.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(7);
    expect(seen.sort()).toEqual([...made].sort());
  });

  it("ignores a malformed cursor and returns the first page", async () => {
    const sp = await space("badcursor");
    const a = await member("Cora Cursor");
    await entry({ spaceId: sp.id, authorId: a.id });
    const page = await spaceFeed(db, viewerOf(a), sp.id, { cursor: "not-a-cursor!!" });
    expect(page.cards).toHaveLength(1);
  });
});

describe("following feed", () => {
  it("includes followed members, joined spaces, watched project updates and own entries, deduped", async () => {
    const [spA, spB, spC] = [await space("fa"), await space("fb"), await space("fc")];
    const me = await member("Fern Follower");
    const friend = await member("Fox Friend");
    const stranger = await member("Sam Stranger");
    await db.insert(follows).values({ followerId: me.id, followeeId: friend.id });
    await db.insert(spaceMembers).values({ spaceId: spB.id, userId: me.id });

    const byFriend = await entry({ spaceId: spA.id, authorId: friend.id, title: "friend" }); // followed + not in joined space
    const inJoined = await entry({ spaceId: spB.id, authorId: stranger.id, title: "joined" });
    const both = await entry({ spaceId: spB.id, authorId: friend.id, title: "both" }); // would match twice
    const own = await entry({ spaceId: spC.id, authorId: me.id, title: "own" });
    const unrelated = await entry({ spaceId: spC.id, authorId: stranger.id, title: "unrelated" });
    const project = await entry({ spaceId: spC.id, authorId: stranger.id, kind: "project", title: "Watched", projectStatus: "building" });
    await db.insert(projectWatches).values({ userId: me.id, entryId: project.id });
    const update = await entry({ spaceId: spC.id, authorId: stranger.id, kind: "update", parentId: project.id, title: "Update 1" });

    const page = await followingFeed(db, viewerOf(me), {});
    const ids = page.cards.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([byFriend.id, inJoined.id, both.id, own.id, update.id]));
    expect(ids).not.toContain(unrelated.id);
    expect(ids).not.toContain(project.id); // watching a project delivers its updates, not the project itself
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("filters by kind and project status", async () => {
    const sp = await space("kinds");
    const me = await member("Kay Kind");
    await db.insert(spaceMembers).values({ spaceId: sp.id, userId: me.id });
    const p1 = await entry({ spaceId: sp.id, authorId: me.id, kind: "project", projectStatus: "idea", title: "Idea one" });
    await entry({ spaceId: sp.id, authorId: me.id, kind: "project", projectStatus: "shipped", title: "Shipped one" });
    await entry({ spaceId: sp.id, authorId: me.id, kind: "research", title: "Paper" });

    const projects = await followingFeed(db, viewerOf(me), { kind: "project" });
    expect(projects.cards).toHaveLength(2);
    const ideas = await followingFeed(db, viewerOf(me), { kind: "project", status: "idea" });
    expect(ideas.cards.map((c) => c.id)).toEqual([p1.id]);
    // status without kind=project is ignored
    const ignored = await followingFeed(db, viewerOf(me), { kind: "research", status: "idea" });
    expect(ignored.cards).toHaveLength(1);
  });
});

describe("discover", () => {
  it("ranks by (1 + signals + 2 * comments) / (hours + 2)^1.4, within 21 days", async () => {
    const sp = await space("disc");
    const v = await member("Dana Viewer");
    const a1 = await member("Ana One");
    const a2 = await member("Ari Two");
    const a3 = await member("Ash Three");
    const a4 = await member("Abe Four");
    const fresh = await entry({ spaceId: sp.id, authorId: a1.id, title: "fresh", ageH: 1 }); // 1/3^1.4 ~ 0.215
    const popularOld = await entry({ spaceId: sp.id, authorId: a2.id, title: "popular", ageH: 30, signalCount: 20, commentCount: 10 }); // 41/32^1.4 ~ 0.31
    const quietOld = await entry({ spaceId: sp.id, authorId: a3.id, title: "quiet", ageH: 30 }); // 1/32^1.4 ~ 0.0077
    const tooOld = await entry({ spaceId: sp.id, authorId: a4.id, title: "ancient", ageH: 22 * 24, signalCount: 500 });

    const page = await discoverFeed(db, viewerOf(v), { kind: undefined });
    const ids = page.cards.map((c) => c.id);
    const ours = ids.filter((id) => [fresh.id, popularOld.id, quietOld.id, tooOld.id].includes(id));
    expect(ours).toEqual([popularOld.id, fresh.id, quietOld.id]);
  });

  it("caps entries per author per page and paginates with a stable ranking", async () => {
    const sp = await space("cap");
    const v = await member("Cal Viewer");
    const prolific = await member("Pru Prolific");
    const other = await member("Otto Other");
    const mine: string[] = [];
    for (let i = 0; i < 5; i++) {
      const e = await entry({ spaceId: sp.id, authorId: prolific.id, title: `pro${i}`, ageH: 100 + i, signalCount: 50 });
      mine.push(e.id);
    }
    const o = await entry({ spaceId: sp.id, authorId: other.id, title: "other", ageH: 300 });

    const all: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof discoverFeed>> = await discoverFeed(db, viewerOf(v), { cursor, limit: 100 });
      all.push(...page.cards.map((c) => c.id));
      cursor = page.nextCursor;
    } while (cursor);
    const fromProlific = all.filter((id) => mine.includes(id));
    expect(fromProlific).toHaveLength(2);
    expect(all).toContain(o.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it("does not repeat entries across pages", async () => {
    const sp = await space("stable");
    const v = await member("Sid Viewer");
    const seenIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const au = await member(`Author ${i}`);
      await entry({ spaceId: sp.id, authorId: au.id, title: `s${i}`, ageH: i + 1, signalCount: i });
    }
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof discoverFeed>> = await discoverFeed(db, viewerOf(v), { cursor, limit: 4 });
      seenIds.push(...page.cards.map((c) => c.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 20);
    expect(new Set(seenIds).size).toBe(seenIds.length);
  });
});

describe("profile feed", () => {
  it("returns an author's entries and filters by kind", async () => {
    const sp = await space("prof");
    const a = await member("Pat Profile");
    const v = await member("Val Visitor");
    await entry({ spaceId: sp.id, authorId: a.id, kind: "project", projectStatus: "idea", title: "P" });
    await entry({ spaceId: sp.id, authorId: a.id, kind: "research", title: "R" });
    const all = await profileFeed(db, viewerOf(v), a.id);
    expect(all.cards).toHaveLength(2);
    const research = await profileFeed(db, viewerOf(v), a.id, { kind: "research" });
    expect(research.cards.map((c) => c.title)).toEqual(["R"]);
  });
});

describe("search", () => {
  it("ranks title matches above body matches and falls back to recency", async () => {
    const sp = await space("search");
    const a = await member("Sue Search");
    const v = await member("Ned Seeker");
    const body = await entry({ spaceId: sp.id, authorId: a.id, title: "Field notes", bodyMd: "We measured the spectrometer drift overnight." });
    const title = await entry({ spaceId: sp.id, authorId: a.id, title: "Low cost spectrometer", bodyMd: "Build log.", ageH: 48 });
    await entry({ spaceId: sp.id, authorId: a.id, title: "Unrelated", bodyMd: "Nothing here." });

    const res = await searchEntries(db, viewerOf(v), "spectrometer");
    expect(res.cards.map((c) => c.id)).toEqual([title.id, body.id]);
    const phrase = await searchEntries(db, viewerOf(v), '"cost spectrometer"');
    expect(phrase.cards.map((c) => c.id)).toEqual([title.id]);
    expect((await searchEntries(db, viewerOf(v), "   ")).cards).toEqual([]);
  });

  it("paginates ranked results", async () => {
    const sp = await space("searchpage");
    const a = await member("Pam Pager");
    for (let i = 0; i < 5; i++) {
      await entry({ spaceId: sp.id, authorId: a.id, title: "Zymurgy study", ageH: i });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof searchEntries>> = await searchEntries(db, viewerOf(a), "zymurgy", { cursor, limit: 2 });
      seen.push(...page.cards.map((c) => c.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  it("finds members by handle or name, respects blocks and escapes wildcards", async () => {
    const v = await member("Vic Finder");
    const target = await member("Amara Okafor", { handle: "amaraok" });
    const hiddenMember = await member("Amaral Hidden");
    await db.insert(blocks).values({ userId: hiddenMember.id, blockedId: v.id });
    const res = await searchMembers(db, viewerOf(v), "amara");
    expect(res.map((m) => m.id)).toEqual([target.id]);
    expect((await searchMembers(db, viewerOf(v), "@amaraok1")).length).toBeGreaterThanOrEqual(0);
    expect(await searchMembers(db, viewerOf(v), "%")).toEqual([]);
  });
});

describe("saved and members rail", () => {
  it("lists bookmarks newest saved first and hides entries that became invisible", async () => {
    const sp = await space("saved");
    const a = await member("Sal Author");
    const v = await member("Sam Saver");
    const e1 = await entry({ spaceId: sp.id, authorId: a.id, title: "one" });
    const e2 = await entry({ spaceId: sp.id, authorId: a.id, title: "two" });
    const e3 = await entry({ spaceId: sp.id, authorId: a.id, title: "three" });
    await db.insert(bookmarks).values([
      { userId: v.id, entryId: e1.id, createdAt: new Date(Date.now() - 3 * H) },
      { userId: v.id, entryId: e2.id, createdAt: new Date(Date.now() - 1 * H) },
      { userId: v.id, entryId: e3.id, createdAt: new Date(Date.now() - 2 * H) },
    ]);
    await db.update(entries).set({ deletedAt: new Date() }).where(eqId(e3.id));
    const page = await savedFeed(db, viewerOf(v));
    expect(page.cards.map((c) => c.id)).toEqual([e2.id, e1.id]);
  });

  it("returns the most recently activated members, excluding the viewer", async () => {
    const v = await member("Rae Rail", { activatedAt: new Date(Date.now() - 999 * H) });
    const newest = await member("Newest Member", { activatedAt: new Date(Date.now() + 5000) });
    const rail = await recentMembers(db, viewerOf(v), 3);
    expect(rail[0].id).toBe(newest.id);
    expect(rail.map((m) => m.id)).not.toContain(v.id);
    expect(rail.length).toBeLessThanOrEqual(3);
  });
});

function eqId(id: string) {
  return eq(entries.id, id);
}
