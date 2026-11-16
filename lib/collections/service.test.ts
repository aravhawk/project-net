import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { blocks, entries, spaces, users, verifications } from "@/lib/db/schema";
import { collectionFeed, type FeedViewer } from "@/lib/feed/queries";
import {
  addToCollection,
  countSaved,
  createCollection,
  deleteCollection,
  getViewableCollection,
  listCollectionChoices,
  listMemberCollections,
  listMyCollections,
  removeFromCollection,
  updateCollection,
} from "./service";

let db: Db;
let n = 0;
let spaceId: string;

async function member(name: string, over: Partial<typeof users.$inferInsert> = {}) {
  n += 1;
  const handle = `${name.toLowerCase()}${n}`;
  const [u] = await db
    .insert(users)
    .values({ email: `${handle}@example.org`, handle, legalName: name, status: "active", ...over })
    .returning();
  return u;
}
const as = (u: { id: string }, staff = false): FeedViewer => ({ id: u.id, staff });

async function entry(authorId: string, over: Partial<typeof entries.$inferInsert> = {}) {
  n += 1;
  const [e] = await db
    .insert(entries)
    .values({ kind: "note", authorId, spaceId, bodyMd: `Entry ${n}`, publishedAt: new Date(Date.now() - n * 1000), ...over })
    .returning();
  return e;
}

beforeAll(async () => {
  db = await createTestDb();
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning();
  spaceId = s.id;
});

describe("create, rename, describe, delete", () => {
  it("validates names and descriptions and keeps names unique per member", async () => {
    const ada = await member("Ada");
    const bo = await member("Bo");
    await expect(createCollection(db, ada.id, { name: "   " })).rejects.toMatchObject({ code: "validation" });
    await expect(createCollection(db, ada.id, { name: "x".repeat(61) })).rejects.toMatchObject({ code: "validation" });
    await expect(createCollection(db, ada.id, { name: "Ok", description: "d".repeat(281) })).rejects.toMatchObject({ code: "validation" });
    // @ts-expect-error not a visibility
    await expect(createCollection(db, ada.id, { name: "Ok", visibility: "public" })).rejects.toMatchObject({ code: "validation" });

    const { id } = await createCollection(db, ada.id, { name: "  Tide   models ", description: "  Notes  ", visibility: "members" });
    const mine = await listMyCollections(db, ada.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id, name: "Tide models", description: "Notes", visibility: "members", itemCount: 0 });

    await expect(createCollection(db, ada.id, { name: "tide MODELS" })).rejects.toMatchObject({ code: "duplicate" });
    await expect(createCollection(db, bo.id, { name: "tide models" })).resolves.toBeTruthy();
  });

  it("updates only what is passed, allows clearing the description, and refuses non-owners", async () => {
    const ada = await member("Ada");
    const bo = await member("Bo");
    const { id } = await createCollection(db, ada.id, { name: "Reading", description: "Papers" });
    await updateCollection(db, ada.id, id, { name: "To read" });
    let [c] = await listMyCollections(db, ada.id);
    expect(c).toMatchObject({ name: "To read", description: "Papers", visibility: "private" });
    await updateCollection(db, ada.id, id, { description: "", visibility: "members" });
    [c] = await listMyCollections(db, ada.id);
    expect(c).toMatchObject({ description: null, visibility: "members" });

    await expect(updateCollection(db, bo.id, id, { name: "Mine now" })).rejects.toMatchObject({ code: "not_found" });
    await expect(deleteCollection(db, bo.id, id)).rejects.toMatchObject({ code: "not_found" });
    await createCollection(db, ada.id, { name: "Second" });
    await expect(updateCollection(db, ada.id, id, { name: "second" })).rejects.toMatchObject({ code: "duplicate" });
  });

  it("deletes a collection with its items", async () => {
    const ada = await member("Ada");
    const e = await entry(ada.id);
    const { id } = await createCollection(db, ada.id, { name: "Temp" });
    await addToCollection(db, as(ada), id, e.id);
    await deleteCollection(db, ada.id, id);
    expect(await listMyCollections(db, ada.id)).toHaveLength(0);
    expect(await getViewableCollection(db, as(ada), id)).toBeNull();
  });

  it("caps collections per member", async () => {
    const ada = await member("Ada");
    for (let i = 0; i < 50; i++) await createCollection(db, ada.id, { name: `C${i}` });
    await expect(createCollection(db, ada.id, { name: "One more" })).rejects.toMatchObject({ code: "limit" });
  });
});

describe("items", () => {
  it("adds idempotently, lists choices, and removes idempotently", async () => {
    const ada = await member("Ada");
    const e = await entry(ada.id);
    const { id } = await createCollection(db, ada.id, { name: "Keep" });
    const other = await createCollection(db, ada.id, { name: "Other" });
    expect(await addToCollection(db, as(ada), id, e.id)).toEqual({ added: true });
    expect(await addToCollection(db, as(ada), id, e.id)).toEqual({ added: false });
    const choices = await listCollectionChoices(db, ada.id, e.id);
    expect(choices.find((c) => c.id === id)?.has).toBe(true);
    expect(choices.find((c) => c.id === other.id)?.has).toBe(false);
    expect((await listMyCollections(db, ada.id)).find((c) => c.id === id)?.itemCount).toBe(1);
    await removeFromCollection(db, ada.id, id, e.id);
    await removeFromCollection(db, ada.id, id, e.id);
    expect((await listMyCollections(db, ada.id)).find((c) => c.id === id)?.itemCount).toBe(0);
  });

  it("only adds entries the owner can see, and only to their own collections", async () => {
    const ada = await member("Ada");
    const bo = await member("Bo");
    const hidden = await entry(bo.id, { hiddenAt: new Date() });
    const deleted = await entry(bo.id, { deletedAt: new Date() });
    const blockedAuthor = await member("Blocked");
    const fromBlocked = await entry(blockedAuthor.id);
    await db.insert(blocks).values({ userId: ada.id, blockedId: blockedAuthor.id });
    const banned = await member("Banned", { status: "banned" });
    const fromBanned = await entry(banned.id);
    const ownHidden = await entry(ada.id, { hiddenAt: new Date() });
    const { id } = await createCollection(db, ada.id, { name: "Mine" });
    const theirs = await createCollection(db, bo.id, { name: "Theirs" });

    for (const e of [hidden, deleted, fromBlocked, fromBanned]) {
      await expect(addToCollection(db, as(ada), id, e.id)).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(addToCollection(db, as(ada), id, ownHidden.id)).resolves.toEqual({ added: true });
    const visible = await entry(bo.id);
    await expect(addToCollection(db, as(ada), theirs.id, visible.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(addToCollection(db, as(ada, true), id, hidden.id)).resolves.toEqual({ added: true });
  });

  it("pages newest added first with a keyset cursor and skips entries that stopped being visible", async () => {
    const ada = await member("Ada");
    const bo = await member("Bo");
    const { id } = await createCollection(db, ada.id, { name: "Long" });
    const made = [];
    for (let i = 0; i < 5; i++) {
      const e = await entry(bo.id);
      await addToCollection(db, as(ada), id, e.id);
      made.push(e);
      await new Promise((r) => setTimeout(r, 5));
    }
    const first = await collectionFeed(db, as(ada), id, { limit: 2 });
    expect(first.cards.map((c) => c.id)).toEqual([made[4].id, made[3].id]);
    expect(first.nextCursor).toBeTruthy();
    const second = await collectionFeed(db, as(ada), id, { limit: 2, cursor: first.nextCursor });
    expect(second.cards.map((c) => c.id)).toEqual([made[2].id, made[1].id]);
    const third = await collectionFeed(db, as(ada), id, { limit: 2, cursor: second.nextCursor });
    expect(third.cards.map((c) => c.id)).toEqual([made[0].id]);
    expect(third.nextCursor).toBeNull();

    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, made[4].id));
    const after = await collectionFeed(db, as(ada), id, { limit: 10 });
    expect(after.cards.map((c) => c.id)).not.toContain(made[4].id);
  });
});

describe("viewing", () => {
  it("shows members collections to other active members, private ones to nobody else", async () => {
    const ada = await member("Ada");
    const bo = await member("Bo");
    const pub = await createCollection(db, ada.id, { name: "Shared", visibility: "members" });
    const priv = await createCollection(db, ada.id, { name: "Private" });
    expect(await getViewableCollection(db, as(bo), pub.id)).toMatchObject({ isOwner: false, owner: { handle: ada.handle, verified: false } });
    await db.insert(verifications).values({ userId: ada.id, provider: "github", externalId: "ada-1" });
    expect((await getViewableCollection(db, as(bo), pub.id))?.owner.verified).toBe(true);
    expect(await getViewableCollection(db, as(bo), priv.id)).toBeNull();
    expect(await getViewableCollection(db, as(ada), priv.id)).toMatchObject({ isOwner: true });
    expect(await getViewableCollection(db, as(bo), "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("hides shared collections of blocked, blocking, and inactive owners", async () => {
    const ada = await member("Ada");
    const bo = await member("Bo");
    const cy = await member("Cy");
    const pub = await createCollection(db, ada.id, { name: "Shared", visibility: "members" });
    await db.insert(blocks).values({ userId: ada.id, blockedId: bo.id });
    expect(await getViewableCollection(db, as(bo), pub.id)).toBeNull();
    expect(await listMemberCollections(db, as(bo), ada.id)).toEqual([]);
    expect(await listMemberCollections(db, as(cy), ada.id)).toHaveLength(1);
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, ada.id));
    expect(await getViewableCollection(db, as(cy), pub.id)).toBeNull();
    expect(await listMemberCollections(db, as(cy), ada.id)).toEqual([]);
  });

  it("lists only members-visible collections on a profile", async () => {
    const ada = await member("Ada");
    const bo = await member("Bo");
    await createCollection(db, ada.id, { name: "Shared", visibility: "members" });
    await createCollection(db, ada.id, { name: "Secret" });
    const list = await listMemberCollections(db, as(bo), ada.id);
    expect(list.map((c) => c.name)).toEqual(["Shared"]);
  });

  it("counts saved entries the viewer can still see", async () => {
    const ada = await member("Ada");
    expect(await countSaved(db, as(ada))).toBe(0);
  });
});
