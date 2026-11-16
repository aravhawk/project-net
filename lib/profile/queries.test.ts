import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { blocks, collections, follows, mutes, uploads, users, verifications } from "@/lib/db/schema";
import { loadMemberRef } from "@/lib/members/refs";
import { listMemberCollections } from "@/lib/collections/service";
import { getProfile, getProfileWithCollections, safeUrl } from "./queries";

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});

async function user(handle: string, over: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await db
    .insert(users)
    .values({ email: `${handle}@example.org`, handle, legalName: handle.toUpperCase(), status: "active", ...over })
    .returning();
  return u;
}

describe("getProfile", () => {
  it("assembles a profile, shows counts only to the owner, and filters unsafe links", async () => {
    const inviter = await user("inviter");
    const owner = await user("owner", {
      invitedById: inviter.id,
      links: [
        { label: "Site", url: "https://example.org" },
        { label: "Bad", url: "javascript:alert(1)" },
      ],
    });
    const fan = await user("fan");
    await db.insert(follows).values({ followerId: fan.id, followeeId: owner.id });
    await db.insert(verifications).values([
      { userId: owner.id, provider: "orcid", externalId: "0000-0002-1825-0097", handle: "0000-0002-1825-0097" },
      { userId: owner.id, provider: "github", externalId: "42", handle: "octo", profileUrl: "https://github.com/octo" },
    ]);

    const self = await getProfile(db, "OWNER", { id: owner.id, staff: false });
    expect(self?.isSelf).toBe(true);
    expect(self?.counts).toEqual({ followers: 1, following: 0 });
    expect(self?.badges.map((b) => b.provider)).toEqual(["github", "orcid"]);
    expect(self?.badges[1].href).toBe("https://orcid.org/0000-0002-1825-0097");
    expect(self?.links).toEqual([{ label: "Site", url: "https://example.org" }]);
    // Who invited a member is never part of a public profile.
    expect(self).not.toHaveProperty("invitedBy");

    const other = await getProfile(db, "owner", { id: fan.id, staff: false });
    expect(other?.counts).toBeNull();
    expect(other?.viewerFollows).toBe(true);
  });

  it("returns null for unknown, inactive, and members who blocked the viewer; reports viewer blocks", async () => {
    const viewer = await user("viewer");
    const pending = await user("pending", { status: "pending_verification" });
    const blocker = await user("blocker");
    const blocked = await user("blockedone");
    await db.insert(blocks).values([
      { userId: blocker.id, blockedId: viewer.id },
      { userId: viewer.id, blockedId: blocked.id },
    ]);
    expect(await getProfile(db, "nobody", { id: viewer.id, staff: false })).toBeNull();
    expect(await getProfile(db, "pending", { id: viewer.id, staff: false })).toBeNull();
    expect(await getProfile(db, "pending", { id: viewer.id, staff: true })).not.toBeNull();
    expect(await getProfile(db, "blocker", { id: viewer.id, staff: false })).toBeNull();
    expect((await getProfile(db, "blockedone", { id: viewer.id, staff: false }))?.viewerBlocked).toBe(true);
    void pending;
  });
});

describe("getProfile relationships", () => {
  it("reads the ref and the viewer's follow, block and mute from one row, never for the owner", async () => {
    const target = await user("target");
    const viewer = await user("watcher");
    const [avatar] = await db
      .insert(uploads)
      .values({ ownerId: target.id, purpose: "avatar", storageKey: "a", mime: "image/png", bytes: 1, status: "approved" })
      .returning();
    await db.update(users).set({ avatarUploadId: avatar.id }).where(eq(users.id, target.id));
    await db.insert(verifications).values({ userId: target.id, provider: "github", externalId: "t1" });

    const plain = await getProfile(db, "target", { id: viewer.id, staff: false });
    expect(plain).toMatchObject({ viewerFollows: false, viewerBlocked: false, viewerMuted: false });
    expect(plain?.ref).toEqual(await loadMemberRef(db, target.id));
    expect(plain?.ref.avatarUrl).toBeTruthy();
    expect(plain?.ref.verified).toBe(true);

    await db.insert(follows).values({ followerId: viewer.id, followeeId: target.id });
    await db.insert(mutes).values({ userId: viewer.id, targetType: "user", target: target.id });
    // The other direction does not count.
    await db.insert(follows).values({ followerId: target.id, followeeId: viewer.id });
    expect(await getProfile(db, "target", { id: viewer.id, staff: false })).toMatchObject({ viewerFollows: true, viewerMuted: true });
    expect(await getProfile(db, "watcher", { id: viewer.id, staff: false })).toMatchObject({ isSelf: true, viewerFollows: false, viewerMuted: false });
  });
});

describe("getProfileWithCollections", () => {
  it("shows collections exactly when listMemberCollections would", async () => {
    const owner = await user("curator");
    const viewer = await user("reader");
    const staff = await user("staffer", { role: "moderator" });
    const away = await user("away", { status: "suspended" });
    await db.insert(collections).values([
      { ownerId: owner.id, name: "Shared", visibility: "members" },
      { ownerId: owner.id, name: "Mine", visibility: "private" },
      { ownerId: away.id, name: "Away shared", visibility: "members" },
    ]);
    const as = (u: { id: string; role: string }) => ({ id: u.id, staff: u.role !== "member" });
    const names = (r: Awaited<ReturnType<typeof getProfileWithCollections>>) => r?.collections.map((c) => c.name);
    const same = async (handle: string, v: typeof owner, ownerId: string) =>
      expect(names(await getProfileWithCollections(db, handle, as(v)))).toEqual((await listMemberCollections(db, as(v), ownerId)).map((c) => c.name));

    expect(names(await getProfileWithCollections(db, "curator", as(viewer)))).toEqual(["Shared"]);
    await same("curator", viewer, owner.id);
    await same("curator", owner, owner.id);
    // Staff can open a suspended member's profile, but it shares no collections.
    expect(names(await getProfileWithCollections(db, "away", as(staff)))).toEqual([]);
    await same("away", staff, away.id);

    await db.insert(blocks).values({ userId: viewer.id, blockedId: owner.id });
    expect(names(await getProfileWithCollections(db, "curator", as(viewer)))).toEqual([]);
    await same("curator", viewer, owner.id);
    await db.delete(blocks);
    await db.insert(blocks).values({ userId: owner.id, blockedId: viewer.id });
    expect(await getProfileWithCollections(db, "curator", as(viewer))).toBeNull();
    expect(await getProfileWithCollections(db, "nobody-here", as(viewer))).toBeNull();
  });
});

describe("safeUrl", () => {
  it("allows only http and https", () => {
    expect(safeUrl("https://a.org/x")).toBe("https://a.org/x");
    expect(safeUrl("http://a.org")).toBe("http://a.org/");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html,hi")).toBeNull();
    expect(safeUrl("nope")).toBeNull();
    expect(safeUrl(null)).toBeNull();
  });
});
