import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { spaceMembers, spaces, users } from "@/lib/db/schema";
import { listJoinedSpaceIds, listOpenSpaces, pickDefaultSpaceId } from "./composer-data";

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});

describe("default space", () => {
  it("preselects the earliest joined open space, the only space when there is one, or nothing", async () => {
    const [u] = await db.insert(users).values({ email: "c@example.org", handle: "composer", legalName: "C", status: "active" }).returning();
    const [a, b, old] = await db
      .insert(spaces)
      .values([
        { slug: "ca", name: "A", position: 1 },
        { slug: "cb", name: "B", position: 2 },
        { slug: "cold", name: "Old", archivedAt: new Date() },
      ])
      .returning();
    const open = await listOpenSpaces(db);
    expect(pickDefaultSpaceId(open, await listJoinedSpaceIds(db, u.id))).toBe("");

    await db.insert(spaceMembers).values([
      { spaceId: old.id, userId: u.id, joinedAt: new Date(Date.now() - 3000) },
      { spaceId: b.id, userId: u.id, joinedAt: new Date(Date.now() - 2000) },
      { spaceId: a.id, userId: u.id, joinedAt: new Date(Date.now() - 1000) },
    ]);
    const joined = await listJoinedSpaceIds(db, u.id);
    expect(joined).toEqual([old.id, b.id, a.id]);
    // The archived space was joined first but cannot take new entries.
    expect(pickDefaultSpaceId(open, joined)).toBe(b.id);
    expect(pickDefaultSpaceId([{ id: a.id }], [])).toBe(a.id);
  });
});
