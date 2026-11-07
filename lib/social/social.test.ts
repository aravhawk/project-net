import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { blocks, follows, notifications, rateLimits, users } from "@/lib/db/schema";
import { followMember, getFollowCounts, isFollowing, unfollowMember } from "./follows";
import { blockMember, hasBlocked, isBlockedBy, unblockMember } from "./blocks";
import { LIMITS } from "@/lib/rate-limit";

let db: Db;
let n = 0;
async function member(status: "active" | "banned" = "active") {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `m${n}@example.org`, handle: `member${n}`, legalName: `Member ${n}`, status })
    .returning();
  return u;
}

beforeAll(async () => {
  db = await createTestDb();
});

describe("follows", () => {
  it("follows idempotently and notifies once", async () => {
    const a = await member();
    const b = await member();
    await followMember(db, a.id, b.id);
    await followMember(db, a.id, b.id);
    expect(await isFollowing(db, a.id, b.id)).toBe(true);
    const notes = await db.select().from(notifications).where(and(eq(notifications.userId, b.id), eq(notifications.type, "follow")));
    expect(notes).toHaveLength(1);
    expect(notes[0].actorId).toBe(a.id);
    await unfollowMember(db, a.id, b.id);
    expect(await isFollowing(db, a.id, b.id)).toBe(false);
  });

  it("rejects self, inactive and blocked targets", async () => {
    const a = await member();
    const banned = await member("banned");
    const b = await member();
    await expect(followMember(db, a.id, a.id)).rejects.toMatchObject({ code: "invalid" });
    await expect(followMember(db, a.id, banned.id)).rejects.toMatchObject({ code: "not_found" });
    await db.insert(blocks).values({ userId: b.id, blockedId: a.id });
    await expect(followMember(db, a.id, b.id)).rejects.toMatchObject({ code: "blocked" });
  });

  it("enforces the follow rate limit and rolls the follow back", async () => {
    const a = await member();
    const b = await member();
    const windowStart = new Date(Math.floor(Date.now() / 1000 / LIMITS.follow.windowSec) * LIMITS.follow.windowSec * 1000);
    await db.insert(rateLimits).values({ key: `follow:${a.id}`, windowStart, count: LIMITS.follow.max });
    await expect(followMember(db, a.id, b.id)).rejects.toMatchObject({ code: "rate_limited" });
    expect(await isFollowing(db, a.id, b.id)).toBe(false);
  });

  it("counts followers privately for the owner query", async () => {
    const owner = await member();
    const f1 = await member();
    const f2 = await member();
    await followMember(db, f1.id, owner.id);
    await followMember(db, f2.id, owner.id);
    await followMember(db, owner.id, f1.id);
    expect(await getFollowCounts(db, owner.id)).toEqual({ followers: 2, following: 1 });
  });
});

describe("blocks", () => {
  it("blocks idempotently, removes follows both ways, and reports direction", async () => {
    const a = await member();
    const b = await member();
    await followMember(db, a.id, b.id);
    await followMember(db, b.id, a.id);
    await blockMember(db, a.id, b.id);
    await blockMember(db, a.id, b.id);
    const left = await db.select().from(follows).where(eq(follows.followerId, a.id));
    expect(left.filter((f) => f.followeeId === b.id)).toHaveLength(0);
    expect(await isFollowing(db, b.id, a.id)).toBe(false);
    expect(await hasBlocked(db, a.id, b.id)).toBe(true);
    expect(await isBlockedBy(db, b.id, a.id)).toBe(true);
    expect(await hasBlocked(db, b.id, a.id)).toBe(false);
    await unblockMember(db, a.id, b.id);
    expect(await hasBlocked(db, a.id, b.id)).toBe(false);
    await expect(blockMember(db, a.id, a.id)).rejects.toMatchObject({ code: "invalid" });
  });
});
