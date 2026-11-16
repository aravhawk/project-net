import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { blocks, follows, users, verifications } from "@/lib/db/schema";
import { getProfile, safeUrl } from "./queries";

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
