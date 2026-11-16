import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { entries, spaceMembers, spaces, uploads, users, verifications } from "@/lib/db/schema";
import { loadMemberRefs } from "@/lib/members/refs";
import { joinSpace, leaveSpace } from "./service";
import { getSpaceBySlug, listJoinedSpaces, listSpaces, listStewards, listStewardsBySlug } from "./queries";

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});

async function user(i: number) {
  const [u] = await db.insert(users).values({ email: `u${i}@example.org`, handle: `user${i}`, legalName: `User ${i}`, status: "active" }).returning();
  return u;
}

describe("spaces", () => {
  it("joins and leaves idempotently, summarizes counts and roles", async () => {
    const [s] = await db.insert(spaces).values({ slug: "robotics", name: "Robotics", description: "Machines." }).returning();
    await db.insert(spaces).values({ slug: "old", name: "Old", archivedAt: new Date() });
    const a = await user(1);
    const b = await user(2);
    await joinSpace(db, a.id, s.id);
    await joinSpace(db, a.id, s.id);
    await joinSpace(db, b.id, s.id);
    await db.insert(entries).values({ kind: "note", authorId: a.id, spaceId: s.id, bodyMd: "x" });
    await db
      .insert(entries)
      .values({ kind: "note", authorId: a.id, spaceId: s.id, bodyMd: "old", publishedAt: new Date(Date.now() - 30 * 86400_000) });

    const list = await listSpaces(db, a.id);
    expect(list.map((x) => x.slug)).toEqual(["robotics"]);
    expect(list[0]).toMatchObject({ memberCount: 2, entriesThisWeek: 1, role: "member" });
    expect((await getSpaceBySlug(db, "robotics", await user(3).then((u) => u.id)))?.role).toBeNull();
    expect((await listJoinedSpaces(db, a.id)).map((x) => x.slug)).toEqual(["robotics"]);

    await leaveSpace(db, b.id, s.id);
    await leaveSpace(db, b.id, s.id);
    expect((await getSpaceBySlug(db, "robotics", a.id))?.memberCount).toBe(1);
  });

  it("keeps stewards in place and rejects archived or unknown spaces", async () => {
    const [s] = await db.insert(spaces).values({ slug: "bio", name: "Biology" }).returning();
    const [arch] = await db.insert(spaces).values({ slug: "arch", name: "Arch", archivedAt: new Date() }).returning();
    const st = await user(10);
    await db.insert(spaceMembers).values({ spaceId: s.id, userId: st.id, role: "steward" });
    await expect(leaveSpace(db, st.id, s.id)).rejects.toMatchObject({ code: "invalid" });
    expect((await listStewards(db, s.id)).map((m) => m.id)).toEqual([st.id]);
    await expect(joinSpace(db, st.id, arch.id)).rejects.toMatchObject({ code: "invalid" });
    await expect(joinSpace(db, st.id, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ code: "not_found" });
  });

  it("lists active stewards with their refs, by id or by slug", async () => {
    const [s] = await db.insert(spaces).values({ slug: "chem", name: "Chemistry" }).returning();
    const first = await user(20);
    const second = await user(21);
    const banned = await user(22);
    const plain = await user(23);
    await db.update(users).set({ status: "banned" }).where(eq(users.id, banned.id));
    const [avatar] = await db
      .insert(uploads)
      .values({ ownerId: second.id, purpose: "avatar", storageKey: "k", mime: "image/png", bytes: 1, status: "approved" })
      .returning();
    await db.update(users).set({ avatarUploadId: avatar.id }).where(eq(users.id, second.id));
    await db.insert(verifications).values({ userId: first.id, provider: "github", externalId: "s20" });
    await db.insert(spaceMembers).values([
      { spaceId: s.id, userId: first.id, role: "steward", joinedAt: new Date(Date.now() - 2000) },
      { spaceId: s.id, userId: second.id, role: "steward", joinedAt: new Date(Date.now() - 1000) },
      { spaceId: s.id, userId: banned.id, role: "steward" },
      { spaceId: s.id, userId: plain.id },
    ]);
    const refs = await loadMemberRefs(db, [first.id, second.id]);
    const expected = [refs.get(first.id), refs.get(second.id)];
    expect(expected[0]?.verified).toBe(true);
    expect(expected[1]?.avatarUrl).toBeTruthy();
    expect(await listStewards(db, s.id)).toEqual(expected);
    expect(await listStewardsBySlug(db, "chem")).toEqual(expected);
    expect(await listStewardsBySlug(db, "no-such-space")).toEqual([]);
  });
});
