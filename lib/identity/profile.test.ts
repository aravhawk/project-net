import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { auditLog, entries, nameReviews, notificationPrefs, spaces, uploads, users } from "@/lib/db/schema";
import { CHANGE_COOLDOWN_DAYS, changeHandle, changeName, getDigestPref, lastHandleChange, nextAllowedChange, setDigestPref, updateProfile } from "./profile";
import { recordVerification } from "./verify";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

async function project(authorId: string, kind: "project" | "note" = "project") {
  const [space] = await db.insert(spaces).values({ slug: `s-${Math.random().toString(36).slice(2, 8)}`, name: "Test space" }).returning();
  const [row] = await db
    .insert(entries)
    .values({ kind, authorId, spaceId: space.id, title: "Tide table", summary: "x", projectStatus: kind === "project" ? "building" : null })
    .returning();
  return row;
}

describe("updateProfile", () => {
  it("saves trimmed text and normalized links", async () => {
    const me = await makeUser(db);
    await updateProfile(db, me.id, {
      bio: "  Builds things.  ",
      location: "Lyon, France",
      pronouns: "they/them",
      links: [
        { label: "", url: "ada.dev" },
        { label: "Code", url: "https://github.com/ada" },
      ],
    });
    const [row] = await db.select().from(users).where(eq(users.id, me.id));
    expect(row.bio).toBe("Builds things.");
    expect(row.location).toBe("Lyon, France");
    expect(row.links.map((l) => l.url)).toEqual(["https://ada.dev/", "https://github.com/ada"]);
    expect(row.links[0].label).toBe("ada.dev");
  });

  it("enforces limits: bio 280, five links, http(s) only", async () => {
    const me = await makeUser(db);
    await expect(updateProfile(db, me.id, { bio: "x".repeat(281) })).rejects.toMatchObject({ code: "too_long" });
    const six = Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, url: `https://site${i}.example.com` }));
    await expect(updateProfile(db, me.id, { links: six })).rejects.toMatchObject({ code: "too_many" });
    await expect(updateProfile(db, me.id, { links: [{ label: "x", url: "javascript:alert(1)" }] })).rejects.toMatchObject({ code: "invalid_link" });
    await expect(updateProfile(db, me.id, { links: [{ label: "x", url: "https://user:pw@example.com" }] })).rejects.toMatchObject({ code: "invalid_link" });
  });

  it("only features the member's own live projects", async () => {
    const me = await makeUser(db);
    const other = await makeUser(db);
    const mine = await project(me.id);
    const theirs = await project(other.id);
    const note = await project(me.id, "note");
    await updateProfile(db, me.id, { currentProjectId: mine.id });
    expect((await db.select().from(users).where(eq(users.id, me.id)))[0].currentProjectId).toBe(mine.id);
    await expect(updateProfile(db, me.id, { currentProjectId: theirs.id })).rejects.toMatchObject({ code: "invalid_project" });
    await expect(updateProfile(db, me.id, { currentProjectId: note.id })).rejects.toMatchObject({ code: "invalid_project" });
  });

  it("only accepts the member's own, unrejected avatar uploads", async () => {
    const me = await makeUser(db);
    const other = await makeUser(db);
    const mk = (ownerId: string, status: "approved" | "rejected" | "pending", purpose: "avatar" | "cover" = "avatar") =>
      db.insert(uploads).values({ ownerId, purpose, storageKey: `k-${Math.random()}`, mime: "image/webp", bytes: 10, status }).returning().then((r) => r[0]);
    const good = await mk(me.id, "approved");
    await updateProfile(db, me.id, { avatarUploadId: good.id });
    expect((await db.select().from(users).where(eq(users.id, me.id)))[0].avatarUploadId).toBe(good.id);
    await expect(updateProfile(db, me.id, { avatarUploadId: (await mk(other.id, "approved")).id })).rejects.toMatchObject({ code: "invalid_avatar" });
    await expect(updateProfile(db, me.id, { avatarUploadId: (await mk(me.id, "rejected")).id })).rejects.toMatchObject({ code: "invalid_avatar" });
    await expect(updateProfile(db, me.id, { avatarUploadId: (await mk(me.id, "approved", "cover")).id })).rejects.toMatchObject({ code: "invalid_avatar" });
    // Saving without an avatar clears it.
    await updateProfile(db, me.id, {});
    expect((await db.select().from(users).where(eq(users.id, me.id)))[0].avatarUploadId).toBeNull();
  });
});

describe("changeHandle", () => {
  it("changes once, then waits 90 days", async () => {
    const me = await makeUser(db, { handle: "ada_l" });
    expect(await lastHandleChange(db, me.id)).toBeNull();
    await expect(changeHandle(db, me.id, "Ada_Lovelace")).resolves.toEqual({ handle: "ada_lovelace" });
    await expect(changeHandle(db, me.id, "countess")).rejects.toMatchObject({ code: "cooldown" });

    const last = await lastHandleChange(db, me.id);
    expect(last).toBeInstanceOf(Date);
    expect(nextAllowedChange(last)!.getTime()).toBeGreaterThan(Date.now() + (CHANGE_COOLDOWN_DAYS - 1) * 86_400_000);

    // Backdate the change: allowed again.
    await db.update(auditLog).set({ createdAt: new Date(Date.now() - 91 * 86_400_000) }).where(eq(auditLog.action, "user.handle_change"));
    await expect(changeHandle(db, me.id, "countess")).resolves.toEqual({ handle: "countess" });
  });

  it("applies the same screening as registration", async () => {
    await makeUser(db, { handle: "taken_one" });
    const me = await makeUser(db, { handle: "ada_l" });
    for (const bad of ["taken_one", "admin", "ab", "has space", "founder"]) {
      await expect(changeHandle(db, me.id, bad)).rejects.toMatchObject({ code: "handle_unavailable" });
    }
    expect((await db.select().from(users).where(eq(users.id, me.id)))[0].handle).toBe("ada_l");
  });

  it("does nothing, and does not start a cooldown, when the handle is unchanged", async () => {
    const me = await makeUser(db, { handle: "ada_l" });
    await changeHandle(db, me.id, "ada_l");
    expect(await lastHandleChange(db, me.id)).toBeNull();
  });
});

describe("changeName", () => {
  it("queues a review for an unverified new name and sets pending", async () => {
    const me = await makeUser(db, { legalName: "Ada Byron", nameStatus: "auto_ok" });
    await expect(changeName(db, me.id, "Ada Lovelace")).resolves.toEqual({ nameStatus: "pending" });
    const [row] = await db.select().from(users).where(eq(users.id, me.id));
    expect(row).toMatchObject({ legalName: "Ada Lovelace", nameStatus: "pending" });
    expect(row.nameChangedAt).not.toBeNull();
    const reviews = await db.select().from(nameReviews).where(eq(nameReviews.userId, me.id));
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ reason: "name_change", status: "pending", submittedName: "Ada Lovelace" });
  });

  it("approves at once when a connected account already reports the new name", async () => {
    const me = await makeUser(db, { legalName: "Ada Byron", nameStatus: "auto_ok" });
    await recordVerification(db, { userId: me.id, provider: "github", externalId: "55", providerName: "Ada Lovelace" });
    await expect(changeName(db, me.id, "Ada Lovelace")).resolves.toEqual({ nameStatus: "auto_ok" });
    expect(await db.select().from(nameReviews).where(eq(nameReviews.userId, me.id))).toHaveLength(0);
  });

  it("does not close a pending review of the handle when the name changes (#31)", async () => {
    const me = await makeUser(db, { legalName: "Ada Byron", nameStatus: "auto_ok" });
    await db.insert(nameReviews).values([
      { userId: me.id, submittedName: "@ada_l", reason: "screening" },
      { userId: me.id, submittedName: "Ada Byron", reason: "name_change" },
    ]);
    await changeName(db, me.id, "Ada Lovelace");
    const rows = await db.select().from(nameReviews).where(eq(nameReviews.userId, me.id));
    expect(Object.fromEntries(rows.map((r) => [r.submittedName + ":" + r.reason, r.status]))).toMatchObject({
      "@ada_l:screening": "pending",
      "Ada Byron:name_change": "rejected",
      "Ada Lovelace:name_change": "pending",
    });
  });

  it("limits changes to once every 90 days and never rejects automatically", async () => {
    const me = await makeUser(db, { legalName: "Ada Byron", nameStatus: "auto_ok" });
    await changeName(db, me.id, "Ada Lovelace");
    await expect(changeName(db, me.id, "Augusta Ada King")).rejects.toMatchObject({ code: "cooldown" });
    await db.update(users).set({ nameChangedAt: new Date(Date.now() - 91 * 86_400_000) }).where(eq(users.id, me.id));
    await expect(changeName(db, me.id, "Augusta Ada King")).resolves.toMatchObject({ nameStatus: "pending" });
    // The superseded review is closed, the new one is open.
    const reviews = await db.select().from(nameReviews).where(eq(nameReviews.userId, me.id));
    expect(reviews.filter((r) => r.status === "pending")).toHaveLength(1);
  });
});

describe("digest preference", () => {
  it("defaults to daily and stores off, daily or weekly only", async () => {
    const me = await makeUser(db);
    expect(await getDigestPref(db, me.id)).toBe("daily");
    await setDigestPref(db, me.id, "weekly");
    expect(await getDigestPref(db, me.id)).toBe("weekly");
    await setDigestPref(db, me.id, "off");
    expect(await getDigestPref(db, me.id)).toBe("off");
    await expect(setDigestPref(db, me.id, "hourly")).rejects.toMatchObject({ code: "invalid" });
    expect(await db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, me.id))).toHaveLength(1);
  });
});
