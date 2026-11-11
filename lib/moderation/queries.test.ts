import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import { makeComment, makeEntry, makeUser } from "@/test/mod-fixtures";
import { auditLog, invites, nameReviews, uploads, verifications } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { User } from "@/lib/db/schema";
import { flagContent, resolveFlags } from "./flags";
import { getMemberDossier, listFlagGroups, listHeldUploads, listNameReviews, modCounts, searchMembers } from "./queries";

describe("console queries", () => {
  let db: Db;
  let founder: User;
  let mod: User;
  let author: User;

  beforeEach(async () => {
    db = await createTestDb();
    founder = await makeUser(db, { role: "founder" });
    mod = await makeUser(db, { role: "moderator" });
    author = await makeUser(db, { invitedById: founder.id });
  });

  it("groups open flags per target, hidden and heaviest first, with previews and authors", async () => {
    const quiet = await makeEntry(db, author.id, { title: "Quiet one", summary: "A summary" });
    const loud = await makeEntry(db, author.id, { title: "Loud one" });
    const comment = await makeComment(db, quiet.id, author.id);
    const [a, b, c] = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);

    await flagContent(db, a.id, { targetType: "entry", targetId: quiet.id, reason: "spam" });
    for (const u of [a, b, c]) await flagContent(db, u.id, { targetType: "entry", targetId: loud.id, reason: "abuse", detail: "rude" });
    await flagContent(db, b.id, { targetType: "comment", targetId: comment.id, reason: "other" });

    const groups = await listFlagGroups(db);
    expect(groups.map((g) => g.title ?? "comment")).toEqual(["Loud one", "Quiet one", "comment"]);
    const first = groups[0];
    expect(first).toMatchObject({ hidden: true, targetType: "entry", authorRole: "member" });
    expect(first.weight).toBe(3);
    expect(first.flags).toHaveLength(3);
    expect(first.flags[0].detail).toBe("rude");
    expect(first.author?.handle).toBe(author.handle);
    expect(groups[1].preview).toBe("A summary");
    expect(groups[2]).toMatchObject({ targetType: "comment", entryId: quiet.id, preview: "c" });

    expect((await modCounts(db)).flags).toBe(3);
    await resolveFlags(db, mod.id, { targetType: "entry", targetId: loud.id, outcome: "dismissed" });
    expect(await listFlagGroups(db)).toHaveLength(2);
  });

  it("lists held uploads with readable reasons, and counts pending name reviews", async () => {
    await db.insert(uploads).values([
      { ownerId: author.id, purpose: "avatar", storageKey: "k1", mime: "image/webp", bytes: 10, status: "held", scores: { reasons: [{ category: "sexual", score: 0.42 }] } },
      { ownerId: author.id, purpose: "cover", storageKey: "k2", mime: "image/webp", bytes: 10, status: "held", scores: { held: "no_provider_configured" } },
      { ownerId: author.id, purpose: "cover", storageKey: "k3", mime: "image/webp", bytes: 10, status: "approved" },
    ]);
    const held = await listHeldUploads(db);
    expect(held).toHaveLength(2);
    expect(held[0].reasons).toEqual(["sexual 0.42"]);
    expect(held[1].reasons).toEqual(["no scanner configured"]);

    await db.insert(verifications).values({ userId: author.id, provider: "github", externalId: "9", handle: "octo", providerName: "O. Cat" });
    await db.insert(nameReviews).values([
      { userId: author.id, submittedName: "Octavia Cat", providerNames: ["O. Cat"], reason: "provider_mismatch" },
      { userId: author.id, submittedName: "Old", reason: "name_change", status: "approved" },
    ]);
    const names = await listNameReviews(db);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatchObject({ submittedName: "Octavia Cat", providerNames: ["O. Cat"] });
    expect(names[0].verifications[0]).toMatchObject({ provider: "github", providerName: "O. Cat" });
    expect(await modCounts(db)).toMatchObject({ images: 2, names: 1 });
  });

  it("builds a member dossier with inviter, invitees, flags against and history", async () => {
    const kid = await makeUser(db, { invitedById: author.id });
    await db.insert(invites).values({ code: "PN-AAAA-BBBB", issuerId: author.id, status: "open", expiresAt: new Date(Date.now() + 86400000) });
    const entry = await makeEntry(db, author.id, { title: "Thing" });
    const flagger = await makeUser(db);
    await flagContent(db, flagger.id, { targetType: "entry", targetId: entry.id, reason: "spam" });
    await resolveFlags(db, mod.id, { targetType: "entry", targetId: entry.id, outcome: "upheld" });
    await db.insert(auditLog).values({ actorId: mod.id, action: "user.warn", targetType: "user", targetId: author.id, meta: { reason: "Be kind" } });

    const d = await getMemberDossier(db, author.handle.toUpperCase());
    expect(d).not.toBeNull();
    expect(d!.inviter?.id).toBe(founder.id);
    expect(d!.inviterRole).toBe("founder");
    expect(d!.invitees.map((i) => i.id)).toEqual([kid.id]);
    expect(d!.openInvites).toBe(1);
    expect(d!.upheldAgainst).toBe(1);
    expect(d!.openFlagsAgainst).toBe(0);
    expect(d!.history[0]).toMatchObject({ action: "user.warn", reason: "Be kind" });
    expect(d!.history[0].actor?.id).toBe(mod.id);
    expect(await getMemberDossier(db, "nobody_here")).toBeNull();
  });

  it("searches members by handle prefix, name, or email, and ignores wildcards", async () => {
    const found = await searchMembers(db, `@${author.handle.slice(0, 8)}`);
    expect(found.map((m) => m.id)).toContain(author.id);
    expect((await searchMembers(db, author.legalName.toLowerCase())).map((m) => m.id)).toContain(author.id);
    expect(await searchMembers(db, "%")).toEqual([]);
    expect(await searchMembers(db, "   ")).toEqual([]);
  });

  it("lists deleted members as former members and keeps them out of name reviews", async () => {
    const gone = await makeUser(db, { status: "deleted", invitedById: founder.id, nameStatus: "pending" });
    await db.insert(nameReviews).values({ userId: gone.id, submittedName: "Alex Doe", reason: "provider_mismatch" });
    expect(await listNameReviews(db)).toHaveLength(0);
    const entry = await makeEntry(db, gone.id, { title: "Old work" });
    const [a] = await Promise.all([makeUser(db)]);
    await flagContent(db, a.id, { targetType: "entry", targetId: entry.id, reason: "spam" });
    const [g] = await listFlagGroups(db);
    expect(g.author).toMatchObject({ status: "deleted", legalName: "Former member", verified: false });
    const dossier = await getMemberDossier(db, gone.handle);
    expect(dossier?.self).toMatchObject({ status: "deleted", legalName: "Former member" });
    expect((await searchMembers(db, gone.handle))[0]).toMatchObject({ status: "deleted", legalName: "Former member" });
  });
});
