import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { settleRun } from "@/lib/agents/scheduler";
import type { SandboxProvider } from "@/lib/agents/sandbox/types";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import {
  agentEvents,
  agentRuns,
  appSlugs,
  agentSandboxes,
  appeals,
  auditLog,
  bookmarks,
  collectionItems,
  collections,
  comments,
  domainClaims,
  entries,
  flags,
  githubInstallations,
  githubRevocations,
  follows,
  invites,
  mutes,
  notificationPrefs,
  notifications,
  projectWatches,
  signals,
  spaceMembers,
  spaces,
  tagFollows,
  uploads,
  users,
  verifications,
} from "@/lib/db/schema";
import { screenHandle } from "@/lib/identity/screening";
import { getInviteTree } from "@/lib/admin/tree";
import { loadCommentTree } from "@/lib/entries/detail";
import { getSlotSummary } from "@/lib/invites/slots";
import { listInvitees } from "@/lib/invites/queries";
import { getProfile } from "@/lib/profile/queries";
import { getConnection } from "@/lib/agents/launch-kit";
import { fakeGithubClient } from "@/lib/github/fake";
import { retryRevocations } from "@/lib/github/revocations";
import { cancelAccountDeletion, deleteAccountNow, GRACE_MS, listDueAccounts, pruneLeafTombstones, purgeAccount, purgeDueAccounts, requestAccountDeletion, type PurgeDeps } from "./deletion";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

async function world(db: Db) {
  const founder = await makeUser(db, { role: "founder", handle: "founder_x", email: "f@example.org", identityId: "user_founder" });
  const [inviteIn] = await db
    .insert(invites)
    .values({ code: "PN-AAAA-0001", issuerId: founder.id, boundEmail: "a@example.org", reservedEmail: "a@example.org", status: "redeemed", expiresAt: daysAgo(-5) })
    .returning();
  const a = await makeUser(db, {
    handle: "ada_l",
    email: "a@example.org",
    legalName: "Ada Lovelace",
    bio: "Analytical engines",
    location: "London",
    links: [{ label: "Site", url: "https://ada.example" }],
    identityId: "user_ada",
    invitedById: founder.id,
    inviteId: inviteIn.id,
  });
  await db.update(invites).set({ redeemedById: a.id }).where(eq(invites.id, inviteIn.id));
  const b = await makeUser(db, { handle: "bea_k", email: "b@example.org", identityId: "user_bea" });

  const [space] = await db.insert(spaces).values({ slug: "s1", name: "Space 1" }).returning();
  const mk = async (authorId: string, over: Partial<typeof entries.$inferInsert> = {}) =>
    (await db.insert(entries).values({ kind: "note", authorId, spaceId: space.id, bodyMd: "x", bodyHtml: "<p>x</p>", tags: ["t"], ...over }).returning())[0];

  const project = await mk(a.id, { kind: "project", title: "Engine", projectStatus: "building" });
  const ownUpdate = await mk(a.id, { kind: "update", parentId: project.id });
  const othersUpdate = await mk(b.id, { kind: "update", parentId: project.id }); // a collaborator's update under A's project
  const bNote = await mk(b.id, { commentCount: 3, signalCount: 1 });

  const c1 = (await db.insert(comments).values({ entryId: bNote.id, authorId: a.id, bodyMd: "one", bodyHtml: "<p>one</p>" }).returning())[0];
  const c2 = (await db.insert(comments).values({ entryId: bNote.id, authorId: a.id, bodyMd: "two", bodyHtml: "<p>two</p>" }).returning())[0];
  const reply = (await db.insert(comments).values({ entryId: bNote.id, authorId: b.id, parentId: c2.id, depth: 1, bodyMd: "re", bodyHtml: "<p>re</p>" }).returning())[0];
  const onProject = (await db.insert(comments).values({ entryId: project.id, authorId: b.id, bodyMd: "nice", bodyHtml: "<p>nice</p>" }).returning())[0];

  await db.insert(signals).values([{ entryId: bNote.id, userId: a.id }, { entryId: project.id, userId: b.id }]);
  await db.insert(bookmarks).values([{ userId: a.id, entryId: bNote.id }, { userId: b.id, entryId: project.id }]);
  await db.insert(follows).values([{ followerId: a.id, followeeId: b.id }, { followerId: b.id, followeeId: a.id }]);
  await db.insert(projectWatches).values([{ userId: b.id, entryId: project.id }, { userId: a.id, entryId: bNote.id }]);
  await db.insert(spaceMembers).values({ spaceId: space.id, userId: a.id });
  await db.insert(tagFollows).values({ userId: a.id, tag: "robots" });
  await db.insert(mutes).values([{ userId: a.id, targetType: "tag", target: "spam" }, { userId: b.id, targetType: "user", target: a.id }]);
  const [col] = await db.insert(collections).values({ ownerId: a.id, name: "Reading" }).returning();
  await db.insert(collectionItems).values({ collectionId: col.id, entryId: bNote.id });
  await db.insert(notificationPrefs).values({ userId: a.id });
  await db.insert(notifications).values([
    { userId: a.id, type: "comment", actorId: b.id },
    { userId: b.id, type: "comment", actorId: a.id, entryId: bNote.id, commentId: c1.id },
    { userId: b.id, type: "comment", actorId: b.id, entryId: project.id, commentId: onProject.id },
    { userId: b.id, type: "signal", actorId: b.id, entryId: bNote.id },
  ]);
  await db.insert(flags).values([
    { targetType: "entry", targetId: project.id, userId: b.id, reason: "spam" },
    { targetType: "user", targetId: a.id, userId: b.id, reason: "abuse" },
    { targetType: "entry", targetId: bNote.id, userId: a.id, reason: "spam", detail: "private words" },
  ]);
  await db.insert(verifications).values({ userId: a.id, provider: "github", externalId: "42", handle: "ada", providerName: "Ada Lovelace" });
  await db.insert(domainClaims).values({ userId: a.id, domain: "ada.example", token: "t" });
  await db.insert(appeals).values({ userId: a.id, body: "please" });
  const up = await db
    .insert(uploads)
    .values([
      { ownerId: a.id, purpose: "avatar", storageKey: "k1", mime: "image/webp", bytes: 10, status: "approved" },
      { ownerId: a.id, purpose: "inline", storageKey: "k2", mime: "image/webp", bytes: 10, status: "held" },
    ])
    .returning();
  await db.update(users).set({ avatarUploadId: up[0].id, currentProjectId: project.id }).where(eq(users.id, a.id));

  // A invited B (redeemed) and has one open invite for someone else, with a private note.
  const [redeemed] = await db
    .insert(invites)
    .values({ code: "PN-AAAA-0002", issuerId: a.id, boundEmail: "b@example.org", reservedEmail: "b@example.org", status: "redeemed", redeemedById: b.id, note: "Bea from the lab", expiresAt: daysAgo(-5) })
    .returning();
  await db.update(users).set({ invitedById: a.id, inviteId: redeemed.id }).where(eq(users.id, b.id));
  const [open] = await db
    .insert(invites)
    .values({ code: "PN-AAAA-0003", issuerId: a.id, boundEmail: "friend@example.org", reservedEmail: "friend@example.org", status: "open", note: "my friend", expiresAt: daysAgo(-5) })
    .returning();

  return { founder, a, b, space, project, ownUpdate, othersUpdate, bNote, c1, c2, reply, onProject, up, redeemed, open, inviteIn };
}

function deps(): PurgeDeps & { deleted: string[]; identities: string[]; apps: string[] } {
  const deleted: string[] = [];
  const identities: string[] = [];
  const apps: string[] = [];
  return {
    deleted,
    identities,
    apps,
    deleteObject: async (key) => void deleted.push(key),
    deleteApp: async (slug) => void apps.push(slug),
    deleteIdentity: async (id) => void identities.push(id),
  };
}

describe("account deletion", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it("requests deletion, revokes open invites at once, is idempotent, and can be cancelled", async () => {
    const w = await world(db);
    const first = await requestAccountDeletion(db, w.a.id);
    expect(first.alreadyRequested).toBe(false);
    expect(first.deletesOn.getTime() - first.requestedAt.getTime()).toBe(GRACE_MS);
    const again = await requestAccountDeletion(db, w.a.id);
    expect(again.alreadyRequested).toBe(true);
    expect(again.requestedAt.getTime()).toBe(first.requestedAt.getTime());

    // The open invitation is deleted outright, not kept as a revoked one.
    expect(await db.select().from(invites).where(eq(invites.id, w.open.id))).toHaveLength(0);
    const [redeemed] = await db.select().from(invites).where(eq(invites.id, w.redeemed.id));
    expect(redeemed.status).toBe("redeemed");

    await cancelAccountDeletion(db, w.a.id);
    const [a] = await db.select().from(users).where(eq(users.id, w.a.id));
    expect(a.deletionRequestedAt).toBeNull();
    const actions = (await db.select().from(auditLog)).map((r) => r.action);
    expect(actions).toContain("account.deletion_requested");
    expect(actions).toContain("account.deletion_cancelled");
  });

  it("never lets an administrator delete the account from the app", async () => {
    const w = await world(db);
    await expect(requestAccountDeletion(db, w.founder.id)).rejects.toMatchObject({ code: "founder" });
  });

  it("does not purge before the grace period ends or after a cancel", async () => {
    const w = await world(db);
    const d = deps();
    await db.update(users).set({ deletionRequestedAt: daysAgo(29) }).where(eq(users.id, w.a.id));
    expect(await listDueAccounts(db)).toEqual([]);
    expect(await purgeAccount(db, w.a.id, d)).toBe("skipped");
    expect(d.deleted).toEqual([]);

    await db.update(users).set({ deletionRequestedAt: daysAgo(31) }).where(eq(users.id, w.a.id));
    expect(await listDueAccounts(db)).toEqual([w.a.id]);
    await cancelAccountDeletion(db, w.a.id);
    expect(await purgeAccount(db, w.a.id, d)).toBe("skipped");
    expect((await db.select().from(users).where(eq(users.id, w.a.id)))[0].status).toBe("active");
  });

  it("never purges an administrator, even with a stale request", async () => {
    const w = await world(db);
    await db.update(users).set({ deletionRequestedAt: daysAgo(90) }).where(eq(users.id, w.founder.id));
    expect(await listDueAccounts(db)).toEqual([]);
    expect(await purgeAccount(db, w.founder.id, deps())).toBe("skipped");
  });

  it("clears old names, handles and emails from the member's audit entries, and keeps moderation decisions", async () => {
    const w = await world(db);
    const d = deps();
    const target = { targetType: "user", targetId: w.a.id };
    await db.insert(auditLog).values([
      { actorId: w.a.id, action: "user.name_change", ...target, meta: { from: "Ada Byron", to: "Ada Lovelace" } },
      { actorId: w.a.id, action: "user.handle_change", ...target, meta: { from: "ada_b", to: "ada_l" } },
      { actorId: null, action: "user.email_sync", ...target, meta: { from: "old@example.org", to: "a@example.org" } },
      { actorId: w.founder.id, action: "user.warn", ...target, meta: { reason: "spam" } },
      { actorId: w.b.id, action: "user.name_change", targetType: "user", targetId: w.b.id, meta: { from: "Bea", to: "Bea K" } },
      { actorId: w.a.id, action: "verification.remove", targetType: "verification", targetId: crypto.randomUUID(), meta: { provider: "github", handle: "ada-on-github" } },
      { actorId: w.b.id, action: "verification.remove", targetType: "verification", targetId: crypto.randomUUID(), meta: { provider: "github", handle: "bea-on-github" } },
    ]);
    await db.update(users).set({ deletionRequestedAt: daysAgo(31) }).where(eq(users.id, w.a.id));
    expect(await purgeAccount(db, w.a.id, d)).toBe("purged");

    const rows = await db.select().from(auditLog);
    expect(rows.find((r) => r.action === "verification.remove" && r.actorId === w.a.id)?.meta).toEqual({});
    expect(JSON.stringify(rows)).not.toContain("ada-on-github");
    expect(JSON.stringify(rows)).toContain("bea-on-github");
    const metaOf = (action: string, id: string) => rows.find((r) => r.action === action && r.targetId === id)?.meta;
    expect(metaOf("user.name_change", w.a.id)).toEqual({});
    expect(metaOf("user.handle_change", w.a.id)).toEqual({});
    expect(metaOf("user.email_sync", w.a.id)).toEqual({});
    expect(metaOf("user.warn", w.a.id)).toEqual({ reason: "spam" });
    expect(metaOf("user.name_change", w.b.id)).toEqual({ from: "Bea", to: "Bea K" });
    expect(JSON.stringify(rows)).not.toContain("Ada Byron");
  });

  it("purges content, keeps lineage and tombstones the member", async () => {
    const w = await world(db);
    const d = deps();
    await db.update(users).set({ deletionRequestedAt: daysAgo(31) }).where(eq(users.id, w.a.id));

    expect(await purgeDueAccounts(db, d)).toEqual({ purged: 1, failed: 0 });

    // tombstone
    const [a] = await db.select().from(users).where(eq(users.id, w.a.id));
    expect(a).toMatchObject({
      status: "deleted",
      legalName: "Former member",
      handle: `former_${w.a.memberNo}`,
      email: `deleted+${w.a.id}@invalid.local`,
      identityId: null,
      bio: null,
      location: null,
      pronouns: null,
      avatarUploadId: null,
      currentProjectId: null,
      role: "member",
    });
    expect(a.links).toEqual([]);
    // lineage intact in both directions; the inviter's slot stays consumed because the invite stays `redeemed`
    expect(a.invitedById).toBe(w.founder.id);
    const [inviteIn] = await db.select().from(invites).where(eq(invites.id, w.inviteIn.id));
    expect(inviteIn).toMatchObject({ status: "redeemed", redeemedById: w.a.id, boundEmail: null, reservedEmail: null });
    const [b] = await db.select().from(users).where(eq(users.id, w.b.id));
    expect(b.invitedById).toBe(w.a.id);
    const [redeemed] = await db.select().from(invites).where(eq(invites.id, w.redeemed.id));
    expect(redeemed).toMatchObject({ status: "redeemed", redeemedById: w.b.id, note: null });
    expect(await db.select().from(invites).where(eq(invites.id, w.open.id))).toHaveLength(0);

    // entries, and the collaborator update under the member's project, are gone; other members' entries stay
    const remaining = (await db.select({ id: entries.id }).from(entries)).map((r) => r.id);
    expect(remaining).toEqual([w.bNote.id]);

    // comments: the unreplied one is gone, the replied-to one is emptied in place, the reply and others' stay
    const cs = await db.select().from(comments);
    const byId = new Map(cs.map((c) => [c.id, c]));
    expect(byId.has(w.c1.id)).toBe(false);
    expect(byId.get(w.c2.id)).toMatchObject({ bodyMd: "", bodyHtml: "" });
    expect(byId.get(w.c2.id)?.deletedAt).not.toBeNull();
    expect(byId.get(w.reply.id)?.bodyMd).toBe("re");
    expect(byId.has(w.onProject.id)).toBe(false); // on a deleted entry

    // counters on a surviving entry reflect what is left
    const [note] = await db.select().from(entries).where(eq(entries.id, w.bNote.id));
    expect(note.commentCount).toBe(1);
    expect(note.signalCount).toBe(0);

    // everything the member owned or held
    const gone = {
      signals,
      bookmarks,
      projectWatches,
      spaceMembers,
      tagFollows,
      collections,
      collectionItems,
      notificationPrefs,
      verifications,
      domainClaims,
      appeals,
      uploads,
    };
    for (const [name, table] of Object.entries(gone)) {
      expect(await db.select().from(table), name).toHaveLength(0);
    }
    expect(await db.select().from(follows)).toHaveLength(0);
    expect(await db.select().from(mutes)).toHaveLength(0);
    // only a notification between two other members survives
    const nts = await db.select().from(notifications);
    expect(nts).toHaveLength(1);
    expect(nts[0].userId).toBe(w.b.id);
    const fl = await db.select().from(flags);
    expect(fl).toHaveLength(1);
    expect(fl[0].detail).toBeNull();

    // external systems: both objects per upload, and the identity account
    expect(d.deleted.sort()).toEqual(w.up.flatMap((u) => [`${u.id}/full.webp`, `${u.id}/thumb.webp`]).sort());
    expect(d.identities).toEqual(["user_ada"]);

    // not visible anywhere: profile is a 404 for members, and a second run does nothing
    expect(await getProfile(db, `former_${w.a.memberNo}`, { id: w.b.id, staff: false })).toBeNull();
    expect(await getProfile(db, "ada_l", { id: w.b.id, staff: false })).toBeNull();
    expect(await purgeAccount(db, w.a.id, d)).toBe("skipped");
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "account.purged"))).length).toBe(1);
  });

  it("removes the app from GitHub before erasing anything, whichever way the account goes", async () => {
    const w = await world(db);
    const uninstalled: number[] = [];
    const d = { ...deps(), uninstallGithub: async (id: number) => {
      expect(d.identities).toEqual(id === 321 ? [] : ["user_ada"]);
      uninstalled.push(id);
    } };
    await db.insert(githubInstallations).values({ userId: w.a.id, installationId: 321, accountLogin: "ada" });
    await db.update(users).set({ deletionRequestedAt: daysAgo(31) }).where(eq(users.id, w.a.id));
    await purgeDueAccounts(db, d);
    expect(uninstalled).toEqual([321]);
    expect(await db.select().from(githubInstallations).where(eq(githubInstallations.userId, w.a.id))).toEqual([]);

    await db.insert(githubInstallations).values({ userId: w.b.id, installationId: 322, accountLogin: "bea" });
    await deleteAccountNow(db, w.founder.id, w.b.id, d);
    expect(uninstalled).toEqual([321, 322]);
    expect(await db.select().from(githubRevocations)).toEqual([]);
  });

  it("leaves the account and its content intact during a GitHub outage, then erases it on retry", async () => {
    const w = await world(db);
    const d = { ...deps(), uninstallGithub: async () => Promise.reject(new Error("offline")) };
    await db.insert(githubInstallations).values({ userId: w.a.id, installationId: 321, accountLogin: "ada" });
    await db.update(users).set({ deletionRequestedAt: daysAgo(31) }).where(eq(users.id, w.a.id));
    expect(await purgeDueAccounts(db, d)).toEqual({ purged: 0, failed: 1 });
    expect(await db.select().from(githubRevocations)).toMatchObject([{ installationId: 321 }]);
    expect(await db.select().from(githubInstallations).where(eq(githubInstallations.userId, w.a.id))).toHaveLength(1);
    expect(await getConnection(db, w.a.id)).toBeNull();
    expect((await db.select().from(users).where(eq(users.id, w.a.id)))[0].identityId).toBe("user_ada");
    expect(await db.select().from(entries).where(eq(entries.authorId, w.a.id))).not.toHaveLength(0);
    expect(d.deleted).toEqual([]);
    expect(d.identities).toEqual([]);

    const healthy = { ...d, uninstallGithub: fakeGithubClient().uninstall };
    expect(await purgeDueAccounts(db, healthy)).toEqual({ purged: 1, failed: 0 });
    expect(await db.select().from(githubRevocations)).toEqual([]);
    expect(d.identities).toEqual(["user_ada"]);
  });

  it("rolls back completely when storage or the identity provider fails, then succeeds on retry", async () => {
    const w = await world(db);
    await db.update(users).set({ deletionRequestedAt: daysAgo(31) }).where(eq(users.id, w.a.id));

    const failing: PurgeDeps = { deleteObject: async () => {}, deleteApp: async () => {}, deleteIdentity: async () => { throw new Error("clerk down"); } };
    expect(await purgeDueAccounts(db, failing)).toEqual({ purged: 0, failed: 1 });
    const [a] = await db.select().from(users).where(eq(users.id, w.a.id));
    expect(a.status).toBe("active");
    expect((await db.select().from(entries).where(eq(entries.authorId, w.a.id))).length).toBeGreaterThan(0);
    expect((await db.select().from(uploads).where(eq(uploads.ownerId, w.a.id))).length).toBe(2);

    expect(await purgeDueAccounts(db, deps())).toEqual({ purged: 1, failed: 0 });
  });

  it("moves a failing account behind the others, so five stuck purges do not starve later ones (#33)", async () => {
    await world(db);
    const stuck: { id: string }[] = [];
    for (let i = 0; i < 5; i++) stuck.push(await makeUser(db, { handle: `stuck_${i}`, email: `stuck${i}@example.org`, identityId: `user_stuck_${i}`, deletionRequestedAt: daysAgo(40 - i) }));
    const later: { id: string }[] = [];
    for (let i = 0; i < 2; i++) later.push(await makeUser(db, { handle: `later_${i}`, email: `later${i}@example.org`, identityId: `user_later_${i}`, deletionRequestedAt: daysAgo(35 - i) }));
    const stuckIds = new Set(stuck.map((u) => `user_stuck_${stuck.indexOf(u)}`));
    const failing: PurgeDeps = { ...deps(), deleteIdentity: async (id: string) => { if (stuckIds.has(id)) throw new Error("clerk down"); } };

    expect(await purgeDueAccounts(db, failing)).toEqual({ purged: 0, failed: 5 });
    expect(await listDueAccounts(db)).toEqual(expect.arrayContaining(later.map((u) => u.id)));
    expect(await purgeDueAccounts(db, failing)).toEqual({ purged: 2, failed: 3 });
    for (const u of later) expect((await db.select().from(users).where(eq(users.id, u.id)))[0]?.status ?? "deleted").toBe("deleted");
  });

  it("skips the identity provider for development identities", async () => {
    const w = await world(db);
    await db.update(users).set({ identityId: "dev:a@example.org", deletionRequestedAt: daysAgo(31) }).where(eq(users.id, w.a.id));
    const d = deps();
    expect(await purgeAccount(db, w.a.id, d)).toBe("purged");
    expect(d.identities).toEqual([]);
  });

  it("only purges accounts that asked, oldest first, a few per run", async () => {
    const people = await Promise.all([0, 1, 2].map(() => makeUser(db)));
    await db.update(users).set({ deletionRequestedAt: daysAgo(40) }).where(eq(users.id, people[0].id));
    await db.update(users).set({ deletionRequestedAt: daysAgo(35) }).where(eq(users.id, people[1].id));
    expect(await listDueAccounts(db)).toEqual([people[0].id, people[1].id]);
    expect(await listDueAccounts(db, new Date(), 1)).toEqual([people[0].id]);
    expect((await db.select().from(users).where(and(eq(users.id, people[2].id), eq(users.status, "active")))).length).toBe(1);
  });
});

describe("a member nobody was invited by", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  async function invited(inviterId: string, n: number) {
    const [invite] = await db
      .insert(invites)
      .values({ code: `PN-LEAF-000${n}`, issuerId: inviterId, status: "redeemed", expiresAt: daysAgo(-5) })
      .returning();
    const member = await makeUser(db, { handle: `leaf_${n}`, email: `leaf${n}@example.org`, invitedById: inviterId, inviteId: invite.id });
    await db.update(invites).set({ redeemedById: member.id }).where(eq(invites.id, invite.id));
    return { invite, member };
  }

  it("is removed completely, returns the inviter's slot and leaves no Former member in the lineage", async () => {
    const inviter = await makeUser(db, { handle: "inviter_1", email: "inviter1@example.org" });
    const keeper = await invited(inviter.id, 1);
    const spare = await invited(inviter.id, 2);
    expect((await getSlotSummary(db, inviter.id)).redeemed).toBe(2);

    await deleteAccountNow(db, (await makeUser(db, { role: "founder" })).id, spare.member.id, deps());

    expect(await db.select().from(users).where(eq(users.id, spare.member.id))).toHaveLength(0);
    expect(await db.select().from(invites).where(eq(invites.id, spare.invite.id))).toHaveLength(0);
    expect((await getSlotSummary(db, inviter.id)).redeemed).toBe(1);
    expect((await listInvitees(db, inviter.id)).map((i) => i.id)).toEqual([keeper.member.id]);
    const { roots } = await getInviteTree(db);
    expect(roots.flatMap((r) => [r, ...r.children]).some((n) => n.status === "deleted")).toBe(false);
  });

  it("keeps replies to their comments under an emptied placeholder", async () => {
    const inviter = await makeUser(db, { handle: "inviter_3", email: "inviter3@example.org" });
    const { member } = await invited(inviter.id, 6);
    const reader = await makeUser(db, { handle: "reader_1", email: "reader1@example.org" });
    const [space] = await db.insert(spaces).values({ slug: "s2", name: "Space 2" }).returning();
    const [note] = await db
      .insert(entries)
      .values({ kind: "note", authorId: inviter.id, spaceId: space.id, bodyMd: "x", bodyHtml: "<p>x</p>", tags: ["t"] })
      .returning();
    const [parent] = await db.insert(comments).values({ entryId: note.id, authorId: member.id, bodyMd: "q", bodyHtml: "<p>q</p>" }).returning();
    await db.insert(comments).values({ entryId: note.id, authorId: reader.id, parentId: parent.id, depth: 1, bodyMd: "a", bodyHtml: "<p>a</p>" });

    await deleteAccountNow(db, (await makeUser(db, { role: "founder" })).id, member.id, deps());

    expect(await db.select().from(users).where(eq(users.id, member.id))).toHaveLength(0);
    const tree = await loadCommentTree(db, { id: reader.id, staff: false }, note);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ id: parent.id, state: "deleted", author: null, bodyHtml: "" });
    expect(tree[0].children.map((c) => c.state)).toEqual(["ok"]);
  });

  it("also works through the grace period purge", async () => {
    const inviter = await makeUser(db, { handle: "inviter_2", email: "inviter2@example.org" });
    const { member } = await invited(inviter.id, 3);
    await db.update(users).set({ deletionRequestedAt: daysAgo(31) }).where(eq(users.id, member.id));
    expect(await purgeDueAccounts(db, deps())).toEqual({ purged: 1, failed: 0 });
    expect(await db.select().from(users).where(eq(users.id, member.id))).toHaveLength(0);
    expect((await getSlotSummary(db, inviter.id)).redeemed).toBe(0);
  });

  it("takes a Former member above it along once nobody is left below", async () => {
    const root = await makeUser(db, { handle: "root_1", email: "root1@example.org" });
    const mid = await invited(root.id, 4);
    const low = await invited(mid.member.id, 5);
    const d = deps();
    const founder = await makeUser(db, { role: "founder" });

    await deleteAccountNow(db, founder.id, mid.member.id, d);
    const [tomb] = await db.select().from(users).where(eq(users.id, mid.member.id));
    expect(tomb.status).toBe("deleted");
    expect((await getSlotSummary(db, root.id)).redeemed).toBe(1);

    await deleteAccountNow(db, founder.id, low.member.id, d);
    expect(await db.select().from(users).where(eq(users.id, low.member.id))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, mid.member.id))).toHaveLength(0);
    expect(await db.select().from(invites).where(eq(invites.id, mid.invite.id))).toHaveLength(0);
    expect((await getSlotSummary(db, root.id)).redeemed).toBe(0);
  });

  it("is cleaned up after the fact when an earlier deletion left a Former member behind", async () => {
    const root = await makeUser(db, { handle: "root_2", email: "root2@example.org" });
    const keeper = await invited(root.id, 7);
    const mid = await invited(root.id, 8);
    const low = await invited(mid.member.id, 9);
    const tombstone = { status: "deleted" as const, legalName: "Former member", email: "gone@invalid.local" };
    await db.update(users).set({ ...tombstone, handle: "former_a" }).where(eq(users.id, low.member.id));
    await db.update(users).set({ ...tombstone, email: "gone2@invalid.local", handle: "former_b" }).where(eq(users.id, mid.member.id));
    const other = await invited(keeper.member.id, 10);
    await db.update(users).set({ ...tombstone, email: "gone3@invalid.local", handle: "former_c" }).where(eq(users.id, keeper.member.id));
    expect((await getSlotSummary(db, root.id)).redeemed).toBe(2);

    expect(await pruneLeafTombstones(db)).toBe(2);

    expect(await db.select().from(users).where(eq(users.id, low.member.id))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, mid.member.id))).toHaveLength(0);
    expect(await db.select().from(invites).where(eq(invites.id, mid.invite.id))).toHaveLength(0);
    expect((await getSlotSummary(db, root.id)).redeemed).toBe(1);
    const [kept] = await db.select().from(users).where(eq(users.id, keeper.member.id));
    expect(kept.status).toBe("deleted");
    expect(await db.select().from(users).where(eq(users.id, other.member.id))).toHaveLength(1);
    expect(await pruneLeafTombstones(db)).toBe(0);
  });
});

describe("deleted members", () => {
  it("keep their tombstone handle reserved so nobody can take it first", () => {
    expect(screenHandle("former_12")).toEqual({ ok: false, reason: "reserved" });
    expect(screenHandle("former12")).toEqual({ ok: false, reason: "reserved" });
    expect(screenHandle("former_friend")).toMatchObject({ ok: true });
  });

  it("are never shown in profile lookups for ordinary members", async () => {
    const db = await createTestDb();
    const viewer = await makeUser(db);
    const gone = await makeUser(db, { status: "deleted", handle: "former_9", legalName: "Former member", identityId: null });
    expect(await getProfile(db, gone.handle, { id: viewer.id, staff: false })).toBeNull();
  });
});

describe("an administrator deleting an account on the spot", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });
  it("erases it now, releases every connected account, and keeps only the tombstone", async () => {
    const w = await world(db);
    const d = deps();
    await db.insert(verifications).values({ userId: w.a.id, provider: "orcid", externalId: "0000-0001-2345-6789", handle: "0000-0001-2345-6789" });
    expect(w.a.status).toBe("active");

    const res = await deleteAccountNow(db, w.founder.id, w.a.id, d);
    expect(res.released.sort()).toEqual(["GitHub", "ORCID"]);
    expect(d.identities).toEqual(["user_ada"]);
    expect(d.deleted.length).toBeGreaterThan(0);

    const [a] = await db.select().from(users).where(eq(users.id, w.a.id));
    expect(a).toMatchObject({ status: "deleted", legalName: "Former member", identityId: null, bio: null, role: "member" });
    expect(a.email).toMatch(/^deleted\+.*@invalid\.local$/);
    expect(await db.select().from(entries).where(eq(entries.authorId, w.a.id))).toHaveLength(0);
    expect(await db.select().from(domainClaims).where(eq(domainClaims.userId, w.a.id))).toHaveLength(0);
    expect(await db.select().from(invites).where(eq(invites.id, w.open.id))).toHaveLength(0);
    // The lineage stays: the administrator's invitation of ada is still there.
    expect((await db.select().from(invites).where(eq(invites.id, w.inviteIn.id)))[0].status).toBe("redeemed");
    const log = await db.select().from(auditLog).where(eq(auditLog.action, "account.delete"));
    expect(log).toHaveLength(1);
    expect(log[0].actorId).toBe(w.founder.id);

    // The released GitHub and ORCID accounts can be linked to a new account straight away.
    const fresh = await makeUser(db, { handle: "ada_two", email: "a2@example.org", identityId: "user_ada_two" });
    await expect(
      db.insert(verifications).values([
        { userId: fresh.id, provider: "github", externalId: "42", handle: "ada" },
        { userId: fresh.id, provider: "orcid", externalId: "0000-0001-2345-6789", handle: "0000-0001-2345-6789" },
      ]),
    ).resolves.toBeTruthy();
  });

  it("works even when the member never asked for deletion, and on a banned or pending account", async () => {
    const w = await world(db);
    await db.update(users).set({ status: "banned" }).where(eq(users.id, w.b.id));
    await expect(deleteAccountNow(db, w.founder.id, w.b.id, deps())).resolves.toBeTruthy();
    expect(await db.select().from(users).where(eq(users.id, w.b.id))).toHaveLength(0);
  });

  it("is for administrators only, never on an administrator or yourself, and not twice", async () => {
    const w = await world(db);
    const d = deps();
    const mod = await makeUser(db, { role: "moderator" });
    await expect(deleteAccountNow(db, mod.id, w.a.id, d)).rejects.toMatchObject({ code: "forbidden" });
    await expect(deleteAccountNow(db, w.a.id, w.b.id, d)).rejects.toMatchObject({ code: "forbidden" });
    await expect(deleteAccountNow(db, w.founder.id, w.founder.id, d)).rejects.toMatchObject({ code: "forbidden" });
    const other = await makeUser(db, { role: "founder" });
    await expect(deleteAccountNow(db, w.founder.id, other.id, d)).rejects.toMatchObject({ code: "forbidden" });
    expect(d.identities).toEqual([]);
    expect((await db.select().from(users).where(eq(users.id, w.a.id)))[0].status).toBe("active");

    await deleteAccountNow(db, w.founder.id, w.a.id, d);
    await expect(deleteAccountNow(db, w.founder.id, w.a.id, d)).rejects.toMatchObject({ code: "invalid" });
  });

  it("leaves everything in place when the identity provider fails", async () => {
    const w = await world(db);
    const failing: PurgeDeps = { deleteObject: async () => {}, deleteApp: async () => {}, deleteIdentity: async () => { throw new Error("clerk down"); } };
    await expect(deleteAccountNow(db, w.founder.id, w.a.id, failing)).rejects.toThrow("clerk down");
    expect((await db.select().from(users).where(eq(users.id, w.a.id)))[0].status).toBe("active");
    expect(await db.select().from(verifications).where(eq(verifications.userId, w.a.id))).toHaveLength(1);
  });

  it("disables the connection without erasing the account when GitHub is down, then allows a retry", async () => {
    const w = await world(db);
    const d = { ...deps(), uninstallGithub: async () => { throw new Error("offline"); } };
    await db.insert(githubInstallations).values({ userId: w.b.id, installationId: 322, accountLogin: "bea" });
    await expect(deleteAccountNow(db, w.founder.id, w.b.id, d)).rejects.toMatchObject({ code: "unavailable" });
    expect((await db.select().from(users).where(eq(users.id, w.b.id)))[0].identityId).toBe("user_bea");
    expect(await db.select().from(githubRevocations)).toMatchObject([{ installationId: 322 }]);
    expect(await getConnection(db, w.b.id)).toBeNull();
    expect(d.identities).toEqual([]);

    expect(await retryRevocations(db, fakeGithubClient())).toEqual({ confirmed: 1, pending: 0 });
    expect(await db.select().from(users).where(eq(users.id, w.b.id))).toHaveLength(1);
    await deleteAccountNow(db, w.founder.id, w.b.id, d);
    expect(d.identities).toEqual(["user_bea"]);
    expect(await db.select().from(users).where(eq(users.id, w.b.id))).toEqual([]);
  });
});

describe("builder apps and their saved source", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  const run = async (userId: string, appSlug: string | null) => {
    const [row] = await db.insert(agentRuns).values({ userId, agent: "ship_it", prompt: "a study timer", appSlug }).returning();
    await db.insert(agentEvents).values({ runId: row.id, seq: 1, kind: "status", payload: { kind: "status", verb: "Planning" } });
    return row;
  };

  it("deletes each app the member made once, however many edit runs share its address, and no one else's", async () => {
    const member = await makeUser(db, { deletionRequestedAt: daysAgo(31) });
    const other = await makeUser(db);
    await run(member.id, "study-timer-aaaaaa");
    await run(member.id, "study-timer-aaaaaa");
    await run(member.id, "pomodoro-bbbbbb");
    await run(member.id, null);
    await run(other.id, "their-app-cccccc");
    const d = deps();
    expect(await purgeAccount(db, member.id, d)).toBe("purged");
    expect([...d.apps].sort()).toEqual(["pomodoro-bbbbbb", "study-timer-aaaaaa"]);
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, member.id))).toEqual([]);
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, other.id))).toHaveLength(1);
  });

  it("never deletes an app the registry gives to another member, even when this member has old runs under that address (#4)", async () => {
    const member = await makeUser(db, { deletionRequestedAt: daysAgo(31) });
    const other = await makeUser(db);
    const theirs = await run(other.id, "shared-name");
    await run(member.id, "shared-name");
    await db.insert(appSlugs).values({ slug: "shared-name", userId: other.id, runId: theirs.id });
    const d = deps();
    expect(await purgeAccount(db, member.id, d)).toBe("purged");
    expect(d.apps).toEqual([]);
    expect(await db.select().from(appSlugs)).toMatchObject([{ slug: "shared-name", userId: other.id, releasedAt: null }]);
  });

  it("registers and deletes an app the registry never recorded when this member's run was the first to use it, and names a Launch Kit artifact by its run id (#4, #19)", async () => {
    const member = await makeUser(db, { deletionRequestedAt: daysAgo(31) });
    await run(member.id, "legacy-app");
    const [kit] = await db.insert(agentRuns).values({ userId: member.id, agent: "launch_kit", prompt: "kit", appSlug: "not-the-artifact" }).returning();
    const d = deps();
    expect(await purgeAccount(db, member.id, d)).toBe("purged");
    expect([...d.apps].sort()).toEqual(["legacy-app", `lk-${kit.id.replaceAll("-", "")}`].sort());
    expect(await db.select().from(appSlugs)).toMatchObject([{ slug: "legacy-app", userId: null }]);
  });

  it("frees the member's addresses with no owner left, holds them, and keeps everyone else's", async () => {
    const member = await makeUser(db, { deletionRequestedAt: daysAgo(31) });
    const other = await makeUser(db);
    for (const [slug, userId] of [["study-timer", member.id], ["pomodoro", member.id], ["their-app", other.id]] as const) {
      const row = await run(userId, slug);
      await db.insert(appSlugs).values({ slug, userId, runId: row.id });
    }
    const failing = { ...deps(), deleteApp: async (slug: string) => { if (slug === "pomodoro") throw new Error("apps worker down"); } };
    expect(await purgeDueAccounts(db, failing)).toEqual({ purged: 0, failed: 1 });
    expect((await db.select().from(appSlugs).where(eq(appSlugs.userId, member.id))).map((r) => r.releasedAt)).toEqual([null, null]);

    expect(await purgeAccount(db, member.id, deps())).toBe("purged");
    const rows = Object.fromEntries((await db.select().from(appSlugs)).map((r) => [r.slug, r]));
    expect(rows["study-timer"]).toMatchObject({ userId: null, runId: null });
    expect(rows["pomodoro"]).toMatchObject({ userId: null, runId: null });
    expect(rows["study-timer"].releasedAt).toBeInstanceOf(Date);
    expect(rows["their-app"]).toMatchObject({ userId: other.id, releasedAt: null });
  });

  it("keeps the runs that name an app, and the account, until the Worker has deleted it, then finishes on a retry", async () => {
    const member = await makeUser(db, { deletionRequestedAt: daysAgo(31) });
    const first = await run(member.id, "study-timer-aaaaaa");
    await run(member.id, "study-timer-aaaaaa");
    await run(member.id, "pomodoro-bbbbbb");
    const failing = { ...deps(), deleteApp: async (slug: string) => { if (slug === "pomodoro-bbbbbb") throw new Error("apps worker down"); } };
    expect(await purgeDueAccounts(db, failing)).toEqual({ purged: 0, failed: 1 });
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0].status).toBe("active");
    const rows = await db.select().from(agentRuns).where(eq(agentRuns.userId, member.id));
    expect(rows.map((r) => r.appSlug).sort()).toEqual(["pomodoro-bbbbbb", "study-timer-aaaaaa", "study-timer-aaaaaa"]);
    expect(await db.select().from(agentEvents).where(eq(agentEvents.runId, first.id))).toHaveLength(1);

    const d = deps();
    expect(await purgeDueAccounts(db, d)).toEqual({ purged: 1, failed: 0 });
    expect([...d.apps].sort()).toEqual(["pomodoro-bbbbbb", "study-timer-aaaaaa"]);
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, member.id))).toEqual([]);
  });

  it("an administrator deleting the account on the spot deletes the apps too, and leaves everything if the Worker fails", async () => {
    const founder = await makeUser(db, { role: "founder" });
    const member = await makeUser(db);
    await run(member.id, "study-timer-aaaaaa");
    const failing = { ...deps(), deleteApp: async () => { throw new Error("apps worker down"); } };
    await expect(deleteAccountNow(db, founder.id, member.id, failing)).rejects.toThrow("apps worker down");
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0].status).toBe("active");
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, member.id))).toHaveLength(1);

    const d = deps();
    await deleteAccountNow(db, founder.id, member.id, d);
    expect(d.apps).toEqual(["study-timer-aaaaaa"]);
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, member.id))).toEqual([]);
  });

  /** A provider that is not the fake one, so settleRun runs its real tenant removal against scripted answers. */
  const provider = (failRemoval: () => boolean) => {
    const execs: string[] = [];
    const destroyed: string[] = [];
    const stub = {
      name: "e2b",
      exec: async (_id: string, command: string) => {
        execs.push(command);
        return command.includes("userdel") && failRemoval() ? { exitCode: 1, stdout: "", stderr: "busy" } : { exitCode: 0, stdout: "", stderr: "" };
      },
      destroy: async (id: string) => void destroyed.push(id),
    } as unknown as SandboxProvider;
    return { stub, execs, destroyed };
  };

  async function sandboxWorld() {
    const member = await makeUser(db, { deletionRequestedAt: daysAgo(31) });
    const neighbour = await makeUser(db);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const [shared] = await db.insert(agentSandboxes).values({ provider: "e2b", providerId: "sbx-shared", tenants: 2, expiresAt }).returning();
    const [alone] = await db.insert(agentSandboxes).values({ provider: "e2b", providerId: "sbx-alone", tenants: 1, expiresAt }).returning();
    const [mine, theirs, second] = await db
      .insert(agentRuns)
      .values([
        { userId: member.id, agent: "ship_it", prompt: "a study timer", status: "running", appSlug: "study-timer-aaaaaa", sandboxRowId: shared.id, tenantSlot: 0 },
        { userId: neighbour.id, agent: "ship_it", prompt: "other", status: "running", appSlug: "other-bbbbbb", sandboxRowId: shared.id, tenantSlot: 1 },
        { userId: member.id, agent: "ship_it", prompt: "a second", status: "running", appSlug: "second-cccccc", sandboxRowId: alone.id, tenantSlot: 0 },
      ])
      .returning();
    return { member, neighbour, shared, alone, mine, theirs, second };
  }

  it("stops the member's unfinished runs and removes their tenants through the provider before any row goes", async () => {
    const w = await sandboxWorld();
    const world = provider(() => false);
    const d = { ...deps(), settleRun: (id: string) => settleRun(db, id, { provider: world.stub }) };
    expect(await purgeAccount(db, w.member.id, d)).toBe("purged");
    expect(world.execs.filter((c) => c.includes("userdel"))).toHaveLength(2);
    expect(world.destroyed).toEqual(["sbx-alone"]);
    const [shared] = await db.select().from(agentSandboxes).where(eq(agentSandboxes.id, w.shared.id));
    expect(shared).toMatchObject({ tenants: 1, status: "active" });
    const [alone] = await db.select().from(agentSandboxes).where(eq(agentSandboxes.id, w.alone.id));
    expect(alone).toMatchObject({ tenants: 0, status: "closed" });
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, w.neighbour.id))).toHaveLength(1);
  });

  it.each(["member", "administrator"] as const)("revokes GitHub, then releases sandbox places before %s erasure", async (who) => {
    const w = await sandboxWorld();
    const founder = await makeUser(db, { role: "founder" });
    await db.insert(githubInstallations).values({ userId: w.member.id, installationId: 321, accountLogin: "ada" });
    const world = provider(() => false);
    const steps: string[] = [];
    let offline = true;
    const d: PurgeDeps = {
      ...deps(),
      uninstallGithub: async () => {
        steps.push("revoke");
        if (offline) throw new Error("GitHub offline");
      },
      settleRun: async (id) => {
        steps.push("release");
        await settleRun(db, id, { provider: world.stub });
      },
      deleteApp: async () => { steps.push("erase"); },
    };
    const erase = () => who === "member" ? purgeAccount(db, w.member.id, d) : deleteAccountNow(db, founder.id, w.member.id, d);
    await expect(erase()).rejects.toMatchObject({ code: "unavailable" });
    expect(steps).toEqual(["revoke"]);
    const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, w.mine.id));
    expect(run.status).toBe("running");

    offline = false;
    steps.length = 0;
    await erase();
    expect(steps).toEqual(["revoke", "release", "release", "erase", "erase"]);
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, w.member.id))).toEqual([]);
  });

  it("keeps the run rows, and so the shared slot, while a tenant cannot be removed, and finishes on a retry", async () => {
    const w = await sandboxWorld();
    let down = true;
    const world = provider(() => down);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const d = { ...deps(), settleRun: (id: string) => settleRun(db, id, { provider: world.stub }) };
    expect(await purgeDueAccounts(db, d)).toEqual({ purged: 0, failed: 1 });
    expect((await db.select().from(users).where(eq(users.id, w.member.id)))[0].status).toBe("active");
    const rows = await db.select().from(agentRuns).where(eq(agentRuns.id, w.mine.id));
    expect(rows[0]).toMatchObject({ status: "cancelled", sandboxRowId: w.shared.id, tenantSlot: 0 });
    expect(world.destroyed).toEqual([]);
    expect((await db.select().from(agentSandboxes).where(eq(agentSandboxes.id, w.shared.id)))[0].tenants).toBe(2);

    down = false;
    expect(await purgeDueAccounts(db, d)).toEqual({ purged: 1, failed: 0 });
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, w.member.id))).toEqual([]);
    expect((await db.select().from(agentSandboxes).where(eq(agentSandboxes.id, w.shared.id)))[0].tenants).toBe(1);
  });

  it("does the same for an administrator deleting the account now, and refuses to erase while a place is held without a way to release it", async () => {
    const w = await sandboxWorld();
    const founder = await makeUser(db, { role: "founder" });
    await expect(deleteAccountNow(db, founder.id, w.member.id, deps())).rejects.toThrow(/still holds a place/);
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, w.member.id))).toHaveLength(2);
    const world = provider(() => false);
    await deleteAccountNow(db, founder.id, w.member.id, { ...deps(), settleRun: (id) => settleRun(db, id, { provider: world.stub }) });
    expect(world.execs.some((c) => c.includes("userdel"))).toBe(true);
    expect(await db.select().from(agentRuns).where(eq(agentRuns.userId, w.member.id))).toEqual([]);
  });
});
