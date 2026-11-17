import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db";
import { comments, entries, spaces, users } from "@/lib/db/schema";

const screen = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/identity/screening", () => ({ screenText: (t: string) => screen.fn(t) }));

import { createEntry, updateEntry } from "./service";
import { createComment } from "@/lib/comments/service";
import { externalLinks, normalizeForDuplicate } from "./spam";

let db: Db;
type A = { id: string; role: "member" | "outreach" | "moderator" | "founder" };
let fresh: A;
let veteran: A;
let founder: A;
let spaceId: string;
let entryId: string;

const DAY = 24 * 3600_000;

async function mkUser(handle: string, over: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await db
    .insert(users)
    .values({ email: `${handle}@example.com`, handle, legalName: handle, status: "active", ...over })
    .returning({ id: users.id, role: users.role });
  return u;
}

async function resetTables() {
  const res = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = (res.rows as { tablename: string }[]).map((r) => `"${r.tablename}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} restart identity cascade`));
}

const note = (body: string, over: Record<string, unknown> = {}) => ({ kind: "note", spaceId, tags: ["tides"], body, ...over });

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

beforeEach(async () => {
  await resetTables();
  screen.fn.mockReset().mockReturnValue({ severity: "clean", matches: [] });
  fresh = await mkUser("freshie", { activatedAt: new Date(Date.now() - 2 * DAY) });
  veteran = await mkUser("veteran", { activatedAt: new Date(Date.now() - 30 * DAY) });
  founder = await mkUser("founderf", { role: "founder", activatedAt: new Date() });
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning({ id: spaces.id });
  spaceId = s.id;
  const [e] = await db
    .insert(entries)
    .values({ kind: "note", authorId: veteran.id, spaceId, bodyMd: "A seed entry", tags: ["seed"] })
    .returning({ id: entries.id });
  entryId = e.id;
});

describe("link extraction", () => {
  it("counts distinct external links, ignoring code and this site", () => {
    expect(externalLinks("See [a](https://a.example/x) and https://a.example/x and <https://b.example>.")).toHaveLength(2);
    expect(externalLinks("`https://code.example` and\n```\nhttps://fence.example\n```")).toHaveLength(0);
    expect(externalLinks("www.bare.example and WWW.BARE.EXAMPLE")).toHaveLength(1);
    expect(externalLinks("[me](http://localhost:3000/u/ada)")).toHaveLength(0);
    expect(externalLinks("[rel](/e/123) no links here")).toHaveLength(0);
  });

  it("normalizes text for duplicate detection", () => {
    expect(normalizeForDuplicate("Hello,  World!", null)).toBe("hello world");
    expect(normalizeForDuplicate("Title", "Body\n\nText")).toBe("title body text");
    expect(normalizeForDuplicate("!!!", "...")).toBe("");
  });
});

describe("entry link limit for new members", () => {
  const links = (n: number) => Array.from({ length: n }, (_, i) => `https://site${i}.example/page`).join(" ");

  it("allows up to 3 links in a member's first week and rejects the fourth", async () => {
    await expect(createEntry(db, fresh, note(`Reading ${links(3)}`))).resolves.toBeTruthy();
    await expect(createEntry(db, fresh, note(`Reading more ${links(4)}`))).rejects.toMatchObject({ code: "link_limit" });
  });

  it("counts links in the links field and the summary too", async () => {
    const project = (over: Record<string, unknown>) => ({
      kind: "project",
      spaceId,
      title: "Tide table",
      summary: "A tide predictor.",
      projectStatus: "building",
      body: "",
      ...over,
    });
    const four = Array.from({ length: 4 }, (_, i) => ({ label: `l${i}`, url: `https://x${i}.example` }));
    await expect(createEntry(db, fresh, project({ links: four }))).rejects.toMatchObject({ code: "link_limit" });
    await expect(createEntry(db, fresh, project({ links: four.slice(0, 2), body: "https://y.example https://z.example" }))).rejects.toMatchObject({ code: "link_limit" });
    await expect(createEntry(db, fresh, project({ links: four.slice(0, 3) }))).resolves.toBeTruthy();
  });

  it("also applies when a new member edits links into an existing entry", async () => {
    const { id } = await createEntry(db, fresh, note("A clean entry."));
    await expect(updateEntry(db, fresh, id, note(`Edited ${links(5)}`))).rejects.toMatchObject({ code: "link_limit" });
    await expect(updateEntry(db, fresh, id, note(`Edited ${links(2)}`))).resolves.toBeTruthy();
  });

  it("does not limit established members or staff", async () => {
    await expect(createEntry(db, veteran, note(`Many ${links(6)}`))).resolves.toBeTruthy();
    await expect(createEntry(db, founder, note(`Many administrators ${links(6)}`))).resolves.toBeTruthy();
  });

  it("stops limiting after seven days", async () => {
    await db.update(users).set({ activatedAt: new Date(Date.now() - 8 * DAY) }).where(eq(users.id, fresh.id));
    await expect(createEntry(db, fresh, note(`Plenty ${links(5)}`))).resolves.toBeTruthy();
  });

  it("does not spend the daily entry limit on a rejected entry", async () => {
    await expect(createEntry(db, fresh, note(`Spammy ${links(5)}`))).rejects.toMatchObject({ code: "link_limit" });
    const [row] = await db.execute(sql`select count from rate_limits where key = ${`entry:${fresh.id}`}`).then((r) => r.rows as { count: number }[]);
    expect(row).toBeUndefined();
  });
});

describe("duplicate entries", () => {
  it("rejects the same title and body (normalized) within 24 hours", async () => {
    await createEntry(db, veteran, note("Tides are caused by the moon."));
    await expect(createEntry(db, veteran, note("  tides are   CAUSED by the moon!  "))).rejects.toMatchObject({ code: "duplicate" });
    await expect(createEntry(db, veteran, note("Tides are caused by the moon and sun."))).resolves.toBeTruthy();
  });

  it("compares titles as well as bodies", async () => {
    const ask = (title: string) => ({ kind: "ask", spaceId, title, body: "Same details here." });
    await createEntry(db, veteran, ask("How do I model tides?"));
    await expect(createEntry(db, veteran, ask("how do i model tides"))).rejects.toMatchObject({ code: "duplicate" });
    await expect(createEntry(db, veteran, ask("How do I model waves?"))).resolves.toBeTruthy();
  });

  it("ignores other authors, deleted entries and entries older than 24 hours", async () => {
    const first = await createEntry(db, veteran, note("An original observation."));
    await expect(createEntry(db, founder, note("An original observation."))).resolves.toBeTruthy();
    await db.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, first.id));
    await expect(createEntry(db, veteran, note("An original observation."))).resolves.toBeTruthy();
    await db.update(entries).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(entries.authorId, veteran.id));
    await expect(createEntry(db, veteran, note("An original observation."))).resolves.toBeTruthy();
  });
});

describe("comments", () => {
  it("limits new members to 2 links per comment", async () => {
    await expect(createComment(db, fresh, { entryId, body: "See https://a.example and https://b.example" })).resolves.toBeTruthy();
    await expect(createComment(db, fresh, { entryId, body: "See https://a.example https://b.example https://c.example" })).rejects.toMatchObject({ code: "link_limit" });
    await expect(createComment(db, veteran, { entryId, body: "See https://a.example https://b.example https://c.example" })).resolves.toBeTruthy();
  });

  it("rejects an identical comment on the same entry within 10 minutes", async () => {
    await createComment(db, veteran, { entryId, body: "Great work, thanks for sharing." });
    await expect(createComment(db, veteran, { entryId, body: "great work, thanks for sharing" })).rejects.toMatchObject({ code: "duplicate" });
    // A reply that repeats the text is the same comment from the author's side.
    await expect(createComment(db, veteran, { entryId, body: "Something different." })).resolves.toBeTruthy();
    // Another member may say the same thing.
    await expect(createComment(db, founder, { entryId, body: "Great work, thanks for sharing." })).resolves.toBeTruthy();
  });

  it("allows the repeat after 10 minutes, on another entry, or when the original was deleted", async () => {
    const [other] = await db
      .insert(entries)
      .values({ kind: "note", authorId: veteran.id, spaceId, bodyMd: "Another entry", tags: ["x"] })
      .returning({ id: entries.id });
    const first = await createComment(db, veteran, { entryId, body: "Repeatable remark." });
    await expect(createComment(db, veteran, { entryId: other.id, body: "Repeatable remark." })).resolves.toBeTruthy();
    await db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, first.id));
    await expect(createComment(db, veteran, { entryId, body: "Repeatable remark." })).resolves.toBeTruthy();
    await db.update(comments).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(comments.entryId, entryId));
    await expect(createComment(db, veteran, { entryId, body: "Repeatable remark." })).resolves.toBeTruthy();
  });
});
