import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeEntry, makeUser } from "@/test/mod-fixtures";
import { blocks, bookmarks, comments, entries, entryCollaborators, projectWatches, signals, uploads, users } from "@/lib/db/schema";
import type { Db } from "@/lib/db";
import { COMMENT_EDIT_WINDOW_MS } from "./limits";
import { listSignalers, loadBacklinkCards, loadCommentTree, loadEntryDetail } from "./detail";

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
afterEach(() => vi.unstubAllEnvs());

const member = (u: { id: string }) => ({ id: u.id, staff: false });
const staff = (u: { id: string }) => ({ id: u.id, staff: true });

describe("loadEntryDetail", () => {
  it("applies the visibility rule: deleted, hidden, inactive author and blocks either way", async () => {
    const author = await makeUser(db);
    const reader = await makeUser(db);
    const blocker = await makeUser(db);
    const blocked = await makeUser(db);
    const mod = await makeUser(db, { role: "moderator" });
    const entry = await makeEntry(db, author.id);
    await db.insert(blocks).values([
      { userId: blocker.id, blockedId: author.id },
      { userId: author.id, blockedId: blocked.id },
    ]);

    expect(await loadEntryDetail(db, member(reader), entry.id)).not.toBeNull();
    expect(await loadEntryDetail(db, member(blocker), entry.id)).toBeNull();
    expect(await loadEntryDetail(db, member(blocked), entry.id)).toBeNull();
    expect(await loadEntryDetail(db, member(author), entry.id)).not.toBeNull();
    expect(await loadEntryDetail(db, staff(blocker), entry.id)).not.toBeNull();

    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, entry.id));
    expect(await loadEntryDetail(db, member(reader), entry.id)).toBeNull();
    expect((await loadEntryDetail(db, member(author), entry.id))?.flags.hidden).toBe(true);
    expect(await loadEntryDetail(db, staff(mod), entry.id)).not.toBeNull();

    await db.update(entries).set({ hiddenAt: null }).where(eq(entries.id, entry.id));
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, author.id));
    expect(await loadEntryDetail(db, member(reader), entry.id)).toBeNull();
    expect(await loadEntryDetail(db, staff(mod), entry.id)).not.toBeNull();

    await db.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, entry.id));
    expect(await loadEntryDetail(db, staff(mod), entry.id)).toBeNull();
  });

  it("hides an entry from other members while its author's deletion is pending (#34)", async () => {
    const author = await makeUser(db);
    const reader = await makeUser(db);
    const mod = await makeUser(db, { role: "moderator" });
    const entry = await makeEntry(db, author.id);
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, author.id));
    expect(await loadEntryDetail(db, member(reader), entry.id)).toBeNull();
    expect(await loadEntryDetail(db, member(author), entry.id)).not.toBeNull();
    expect(await loadEntryDetail(db, staff(mod), entry.id)).not.toBeNull();
  });

  it("offers delete to the author, to staff on a member's work, and to staff on staff work only for an administrator (#10)", async () => {
    const author = await makeUser(db);
    const mod = await makeUser(db, { role: "moderator" });
    const other = await makeUser(db, { role: "moderator" });
    const root = await makeUser(db, { role: "founder" });
    const byMember = await makeEntry(db, author.id);
    const byMod = await makeEntry(db, other.id);
    const canDelete = async (viewer: Parameters<typeof loadEntryDetail>[1], id: string) => (await loadEntryDetail(db, viewer, id))?.flags.canDelete;
    expect(await canDelete(member(author), byMember.id)).toBe(true);
    expect(await canDelete(staff(mod), byMember.id)).toBe(true);
    expect(await canDelete(staff(mod), byMod.id)).toBe(false);
    expect(await canDelete({ ...staff(root), administrator: true }, byMod.id)).toBe(true);
    expect(await canDelete(member(author), byMod.id)).toBe(false);
  });

  it("returns the viewer's own signal, save and watch, the author ref and the approved cover", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    const author = await makeUser(db);
    const reader = await makeUser(db);
    const [cover] = await db
      .insert(uploads)
      .values({ ownerId: author.id, purpose: "cover", storageKey: "x", mime: "image/webp", bytes: 1, status: "approved" })
      .returning();
    const project = await makeEntry(db, author.id, { kind: "project", title: "Tide table", projectStatus: "building", coverUploadId: cover.id });
    const plain = await loadEntryDetail(db, member(reader), project.id);
    expect(plain?.flags).toMatchObject({ signaled: false, bookmarked: false, watching: false, isAuthor: false, canPostUpdate: false });
    expect(plain?.author).toMatchObject({ id: author.id, handle: author.handle, legalName: author.legalName, verified: false });
    expect(plain?.coverUrl).toMatch(new RegExp(`^https://media\\.example\\.org/m/${cover.id}/full\\.webp\\?`));

    await db.insert(signals).values({ entryId: project.id, userId: reader.id });
    await db.insert(bookmarks).values({ entryId: project.id, userId: reader.id });
    await db.insert(projectWatches).values({ entryId: project.id, userId: reader.id });
    expect((await loadEntryDetail(db, member(reader), project.id))?.flags).toMatchObject({ signaled: true, bookmarked: true, watching: true });
    expect((await loadEntryDetail(db, member(author), project.id))?.flags).toMatchObject({ signaled: false, isAuthor: true, canPostUpdate: true });

    await db.update(uploads).set({ status: "held" }).where(eq(uploads.id, cover.id));
    expect((await loadEntryDetail(db, member(reader), project.id))?.coverUrl).toBeNull();
  });

  it("lists active collaborators of projects only, and lets them post updates", async () => {
    const author = await makeUser(db);
    const active = await makeUser(db);
    const banned = await makeUser(db, { status: "banned" });
    const project = await makeEntry(db, author.id, { kind: "project", title: "P", projectStatus: "idea" });
    const note = await makeEntry(db, author.id);
    await db.insert(entryCollaborators).values([
      { entryId: project.id, userId: active.id },
      { entryId: project.id, userId: banned.id },
      { entryId: note.id, userId: active.id },
    ]);
    const detail = await loadEntryDetail(db, member(active), project.id);
    expect(detail?.collaborators.map((c) => c.id)).toEqual([active.id]);
    expect(detail?.flags.canPostUpdate).toBe(true);
    expect((await loadEntryDetail(db, member(banned), project.id))?.flags.canPostUpdate).toBe(false);
    const onNote = await loadEntryDetail(db, member(active), note.id);
    expect(onNote?.collaborators).toEqual([]);
    expect(onNote?.flags.canPostUpdate).toBe(false);
  });

  it("shows an update's project unless it is deleted, or hidden from this viewer", async () => {
    const author = await makeUser(db);
    const reader = await makeUser(db);
    const project = await makeEntry(db, author.id, { kind: "project", title: "Parent", projectStatus: "shipped" });
    const update = await makeEntry(db, author.id, { kind: "update", parentId: project.id });
    expect((await loadEntryDetail(db, member(reader), update.id))?.parent).toEqual({ id: project.id, title: "Parent", status: "shipped" });

    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, project.id));
    expect((await loadEntryDetail(db, member(reader), update.id))?.parent).toBeNull();
    expect((await loadEntryDetail(db, member(author), update.id))?.parent?.id).toBe(project.id);

    await db.update(entries).set({ hiddenAt: null, deletedAt: new Date() }).where(eq(entries.id, project.id));
    expect((await loadEntryDetail(db, member(author), update.id))?.parent).toBeNull();

    // A parent id on anything but an update is ignored.
    const note = await makeEntry(db, author.id, { parentId: project.id });
    expect((await loadEntryDetail(db, member(author), note.id))?.parent).toBeNull();
  });

  it("loads the markdown only when the headline needs it", async () => {
    const author = await makeUser(db);
    const note = await makeEntry(db, author.id, { bodyMd: "A **note**" });
    const titled = await makeEntry(db, author.id, { kind: "ask", title: "Why?", bodyMd: "Long question" });
    const update = await makeEntry(db, author.id, { kind: "update", bodyMd: "Progress" });
    expect((await loadEntryDetail(db, member(author), note.id))?.entry.bodyMd).toBe("A **note**");
    expect((await loadEntryDetail(db, member(author), titled.id))?.entry.bodyMd).toBeNull();
    expect((await loadEntryDetail(db, member(author), update.id))?.entry.bodyMd).toBeNull();
    const row = (await loadEntryDetail(db, member(author), titled.id))?.entry;
    expect(row).toMatchObject({ id: titled.id, kind: "ask", title: "Why?", bodyHtml: "<p>Hello</p>", tags: ["x"], links: [] });
    expect(row).not.toHaveProperty("search");
  });
});

describe("loadCommentTree", () => {
  const comment = async (entryId: string, authorId: string, over: Partial<typeof comments.$inferInsert> = {}) => {
    const [c] = await db
      .insert(comments)
      .values({ entryId, authorId, bodyMd: `md ${authorId}`, bodyHtml: `<p>html</p>`, ...over })
      .returning();
    return c;
  };

  it("keeps blocked and inactive authors as placeholders only while they have replies, with refs for the rest", async () => {
    const author = await makeUser(db);
    const reader = await makeUser(db);
    const blocker = await makeUser(db);
    const quiet = await makeUser(db);
    const gone = await makeUser(db, { status: "suspended" });
    const entry = await makeEntry(db, author.id);
    await db.insert(blocks).values({ userId: blocker.id, blockedId: reader.id });
    const t0 = Date.now() - 60_000;
    const a = await comment(entry.id, blocker.id, { createdAt: new Date(t0) });
    await comment(entry.id, quiet.id, { parentId: a.id, depth: 1, createdAt: new Date(t0 + 1000) });
    await comment(entry.id, gone.id, { createdAt: new Date(t0 + 2000) });
    await comment(entry.id, author.id, { createdAt: new Date(t0 + 3000) });

    const tree = await loadCommentTree(db, member(reader), entry);
    expect(tree.map((n) => n.state)).toEqual(["unavailable", "ok"]);
    expect(tree[0]).toMatchObject({ author: null, bodyHtml: "" });
    expect(tree[0].children[0]).toMatchObject({ state: "ok", bodyHtml: "<p>html</p>", author: { id: quiet.id, handle: quiet.handle } });
    expect(tree[1]).toMatchObject({ isEntryAuthor: true, author: { id: author.id } });

    const asStaff = await loadCommentTree(db, staff(reader), entry);
    expect(asStaff.map((n) => n.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("treats a comment author whose deletion is pending as unavailable to other members (#34)", async () => {
    const author = await makeUser(db);
    const leaving = await makeUser(db);
    const reader = await makeUser(db);
    const entry = await makeEntry(db, author.id);
    const c = await comment(entry.id, leaving.id, { createdAt: new Date(Date.now() - 2000) });
    await comment(entry.id, reader.id, { parentId: c.id, depth: 1, createdAt: new Date(Date.now() - 1000) });
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, leaving.id));
    const tree = await loadCommentTree(db, member(reader), entry);
    expect(tree[0]).toMatchObject({ state: "unavailable", author: null, bodyHtml: "" });
  });

  it("offers comment deletion to staff only on a member's comment, and to an administrator on any (#10)", async () => {
    const author = await makeUser(db);
    const mod = await makeUser(db, { role: "moderator" });
    const other = await makeUser(db, { role: "moderator" });
    const entry = await makeEntry(db, author.id);
    const byMember = await comment(entry.id, author.id);
    const byMod = await comment(entry.id, other.id, { createdAt: new Date(Date.now() + 1000) });
    const flags = async (viewer: Parameters<typeof loadCommentTree>[1]) => Object.fromEntries((await loadCommentTree(db, viewer, entry)).map((n) => [n.id, n.canDelete]));
    expect(await flags(staff(mod))).toEqual({ [byMember.id]: true, [byMod.id]: false });
    expect(await flags({ ...staff(mod), administrator: true })).toEqual({ [byMember.id]: true, [byMod.id]: true });
    expect(await flags(member(author))).toEqual({ [byMember.id]: true, [byMod.id]: false });
  });

  it("sends markdown only for the viewer's own comments inside the edit window", async () => {
    const me = await makeUser(db);
    const other = await makeUser(db);
    const entry = await makeEntry(db, other.id);
    const now = new Date();
    await comment(entry.id, me.id, { bodyMd: "fresh", createdAt: new Date(now.getTime() - 1000) });
    await comment(entry.id, me.id, { bodyMd: "old", createdAt: new Date(now.getTime() - COMMENT_EDIT_WINDOW_MS - 1000) });
    await comment(entry.id, other.id, { bodyMd: "theirs", createdAt: new Date(now.getTime() - 500) });
    await comment(entry.id, me.id, { bodyMd: "hidden", hiddenAt: now, createdAt: new Date(now.getTime() - 400) });
    const tree = await loadCommentTree(db, member(me), entry, now);
    expect(tree.map((n) => [n.bodyMd, n.canEdit])).toEqual([
      [null, false],
      ["fresh", true],
      [null, false],
      [null, false],
    ]);
    expect(tree[3]).toMatchObject({ state: "hidden", bodyHtml: "<p>html</p>" });
  });
});

describe("listSignalers", () => {
  it("returns member refs newest first", async () => {
    const author = await makeUser(db);
    const first = await makeUser(db);
    const second = await makeUser(db);
    const entry = await makeEntry(db, author.id);
    await db.insert(signals).values([
      { entryId: entry.id, userId: first.id, createdAt: new Date(Date.now() - 5000) },
      { entryId: entry.id, userId: second.id },
    ]);
    const out = await listSignalers(db, entry.id);
    expect(out.map((m) => m.id)).toEqual([second.id, first.id]);
    expect(out[0]).toMatchObject({ handle: second.handle, legalName: second.legalName, verified: false });
  });
});

describe("loadBacklinkCards", () => {
  it("returns visible backlinks only, newest first, six at most", async () => {
    const author = await makeUser(db);
    const reader = await makeUser(db);
    const blocked = await makeUser(db);
    const pending = await makeUser(db, { deletionRequestedAt: new Date() });
    const target = await makeEntry(db, author.id);
    await db.insert(blocks).values({ userId: reader.id, blockedId: blocked.id });
    const link = { bodyMd: `See /e/${target.id}` };
    const t0 = Date.now() - 100_000;
    const fromBlocked = await makeEntry(db, blocked.id, { ...link, publishedAt: new Date(t0 + 50_000) });
    const fromPending = await makeEntry(db, pending.id, { ...link, publishedAt: new Date(t0 + 40_000) });
    const visible: string[] = [];
    for (let i = 0; i < 8; i++) visible.unshift((await makeEntry(db, author.id, { ...link, publishedAt: new Date(t0 + i * 1000) })).id);

    const cards = await loadBacklinkCards(db, member(reader), target.id);
    expect(cards.map((c) => c.id)).toEqual(visible.slice(0, 6));
    expect(cards.map((c) => c.id)).not.toContain(fromBlocked.id);
    expect(cards.map((c) => c.id)).not.toContain(fromPending.id);
    expect(await loadBacklinkCards(db, member(reader), visible[0])).toEqual([]);
  });
});
