import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { entries, spaceMembers, spaces, users } from "@/lib/db/schema";
import { joinSpace, leaveSpace } from "./service";
import { getSpaceBySlug, listJoinedSpaces, listSpaces, listStewards } from "./queries";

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
});
