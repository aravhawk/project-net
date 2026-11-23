import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db";
import { blocks, comments, entries, notifications, spaces, users } from "@/lib/db/schema";

const screen = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/identity/screening", () => ({ screenText: (t: string) => screen.fn(t) }));

import { createComment, deleteComment, editComment } from "./service";
import { createEntry } from "@/lib/entries/service";
import { FieldError } from "@/lib/entries/validation";

let db: Db;
type A = { id: string; role: "member" | "outreach" | "moderator" | "founder" };
let ada: A, grace: A, linus: A, mod: A;
let entryId: string;

async function mkUser(handle: string, role: A["role"] = "member") {
  const [u] = await db
    .insert(users)
    .values({ email: `${handle}@example.com`, handle, legalName: handle, status: "active", role })
    .returning({ id: users.id, role: users.role });
  return u;
}

/** One migrated database per file; each test starts from empty tables. */
async function resetTables() {
  const res = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = (res.rows as { tablename: string }[]).map((r) => `"${r.tablename}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} restart identity cascade`));
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

beforeEach(async () => {
  await resetTables();
  screen.fn.mockReset().mockReturnValue({ severity: "clean", matches: [] });
  ada = await mkUser("ada");
  grace = await mkUser("grace");
  linus = await mkUser("linus");
  mod = await mkUser("modmod", "moderator");
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning({ id: spaces.id });
  ({ id: entryId } = await createEntry(db, ada, { kind: "note", spaceId: s.id, tags: ["t"], body: "A note" }));
});

const count = async () => (await db.select().from(entries).where(eq(entries.id, entryId)))[0].commentCount;

describe("createComment", () => {
  it("creates, renders markdown, counts and notifies the entry author", async () => {
    const { id } = await createComment(db, grace, { entryId, body: "Nice **work**" });
    const [c] = await db.select().from(comments).where(eq(comments.id, id));
    expect(c.depth).toBe(0);
    expect(c.bodyHtml).toContain("<strong>work</strong>");
    expect(await count()).toBe(1);
    const n = await db.select().from(notifications).where(eq(notifications.userId, ada.id));
    expect(n.map((x) => x.type)).toEqual(["comment"]);
    expect(n[0].commentId).toBe(id);
  });

  it("does not notify authors about their own comments", async () => {
    await createComment(db, ada, { entryId, body: "talking to myself" });
    expect(await db.select().from(notifications)).toHaveLength(0);
  });

  it("nests three levels deep and no further", async () => {
    const a = await createComment(db, grace, { entryId, body: "one" });
    const b = await createComment(db, linus, { entryId, parentId: a.id, body: "two" });
    const c = await createComment(db, grace, { entryId, parentId: b.id, body: "three" });
    const [row] = await db.select().from(comments).where(eq(comments.id, c.id));
    expect(row.depth).toBe(2);
    await expect(createComment(db, linus, { entryId, parentId: c.id, body: "four" })).rejects.toThrow(/three levels/);
  });

  it("notifies the parent author with reply, the entry author with comment, mentions once", async () => {
    const a = await createComment(db, grace, { entryId, body: "root" });
    await db.delete(notifications);
    await createComment(db, linus, { entryId, parentId: a.id, body: "reply cc @grace @modmod @ada" });
    const rows = await db.select().from(notifications);
    const byUser = Object.fromEntries(rows.map((r) => [r.userId, r.type]));
    expect(byUser).toEqual({ [grace.id]: "reply", [ada.id]: "comment", [mod.id]: "mention" });
  });

  it("rejects replies to a missing parent and validates the body", async () => {
    await expect(createComment(db, grace, { entryId, parentId: "00000000-0000-4000-8000-000000000000", body: "x" })).rejects.toThrow(/no longer available/);
    await expect(createComment(db, grace, { entryId, body: "   " })).rejects.toBeInstanceOf(FieldError);
    await expect(createComment(db, grace, { entryId, body: "x".repeat(4001) })).rejects.toBeInstanceOf(FieldError);
  });

  it("blocks commenting across a block and on deleted or hidden entries", async () => {
    await db.insert(blocks).values({ userId: ada.id, blockedId: grace.id });
    await expect(createComment(db, grace, { entryId, body: "hi" })).rejects.toThrow(/can’t comment/);
    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, entryId));
    await expect(createComment(db, linus, { entryId, body: "hi" })).rejects.toThrow(/no longer available/);
    await expect(createComment(db, ada, { entryId, body: "owner can" })).resolves.toBeTruthy();
    await db.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, entryId));
    await expect(createComment(db, ada, { entryId, body: "gone" })).rejects.toThrow(/no longer available/);
  });

  it("blocks severe text", async () => {
    screen.fn.mockReturnValueOnce({ severity: "severe", matches: ["x"] });
    await expect(createComment(db, grace, { entryId, body: "bad" })).rejects.toThrow(/guidelines/);
    expect(await count()).toBe(0);
  });

  it("applies the daily comment limit", async () => {
    for (let i = 0; i < 100; i++) await createComment(db, grace, { entryId, body: `c${i}` });
    await expect(createComment(db, grace, { entryId, body: "over" })).rejects.toThrow(/limit/i);
  });
});

describe("editComment", () => {
  it("allows the author to edit within 15 minutes and marks it edited", async () => {
    const { id } = await createComment(db, grace, { entryId, body: "first" });
    await editComment(db, grace, id, "second @linus");
    const [c] = await db.select().from(comments).where(eq(comments.id, id));
    expect(c.bodyMd).toBe("second @linus");
    expect(c.bodyHtml).toContain("/u/linus");
    expect(c.editedAt).toBeInstanceOf(Date);
    expect((await db.select().from(notifications).where(eq(notifications.userId, linus.id))).map((n) => n.type)).toEqual(["mention"]);
  });

  it("refuses after 15 minutes and for other members", async () => {
    const { id } = await createComment(db, grace, { entryId, body: "first" });
    await expect(editComment(db, linus, id, "hijack")).rejects.toThrow(/Only the author/);
    const later = new Date(Date.now() + 16 * 60 * 1000);
    await expect(editComment(db, grace, id, "late", later)).rejects.toThrow(/15 minutes/);
    const ok = new Date(Date.now() + 14 * 60 * 1000);
    await expect(editComment(db, grace, id, "in time", ok)).resolves.toBeTruthy();
  });
});

describe("deleteComment", () => {
  it("lets a moderator delete a member's comment but not an administrator's or another moderator's (#10)", async () => {
    const root = await mkUser("root", "founder");
    const other = await mkUser("othermod", "moderator");
    const byRoot = await createComment(db, root, { entryId, body: "from the administrator" });
    const byOther = await createComment(db, other, { entryId, body: "from a moderator" });
    await expect(deleteComment(db, mod, byRoot.id)).rejects.toThrow(/administrator/);
    await expect(deleteComment(db, mod, byOther.id)).rejects.toThrow(/administrator/);
    await deleteComment(db, root, byOther.id);
    await deleteComment(db, root, byRoot.id);
    await deleteComment(db, other, (await createComment(db, other, { entryId, body: "mine" })).id);
  });

  it("soft deletes by author or staff and maintains the count", async () => {
    const a = await createComment(db, grace, { entryId, body: "one" });
    const b = await createComment(db, linus, { entryId, body: "two" });
    expect(await count()).toBe(2);
    await expect(deleteComment(db, linus, a.id)).rejects.toThrow(/Only the author/);
    await deleteComment(db, grace, a.id);
    await deleteComment(db, mod, b.id);
    expect(await count()).toBe(0);
    const rows = await db.select().from(comments);
    expect(rows.every((r) => r.deletedAt)).toBe(true);
    await expect(deleteComment(db, grace, a.id)).rejects.toThrow(/no longer available/);
  });
});
