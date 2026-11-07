import { describe, expect, it, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/mod-fixtures";
import { auditLog, invites, nameReviews, notifications, slotGrants, users, verifications } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { User } from "@/lib/db/schema";
import { banMember, reviewName, suspendMember, unsuspendMember, warnMember } from "./members";

describe("member actions", () => {
  let db: Db;
  let founder: User;
  let mod: User;
  let inviter: User;
  let member: User;

  beforeEach(async () => {
    db = await createTestDb();
    founder = await makeUser(db, { role: "founder" });
    mod = await makeUser(db, { role: "moderator" });
    inviter = await makeUser(db);
    member = await makeUser(db, { invitedById: inviter.id });
  });

  const row = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0];
  const actions = async () => (await db.select().from(auditLog)).map((a) => a.action);

  it("requires staff and a reason", async () => {
    await expect(warnMember(db, inviter.id, member.id, "be kind")).rejects.toMatchObject({ code: "forbidden" });
    await expect(warnMember(db, mod.id, member.id, " ")).rejects.toMatchObject({ code: "invalid" });
  });

  it("warns through a notification and audits", async () => {
    await warnMember(db, mod.id, member.id, "Please keep replies on topic.");
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, member.id));
    expect(n).toMatchObject({ type: "moderation", data: { action: "warning" } });
    expect(await actions()).toContain("user.warn");
  });

  it("founders can't be actioned, moderators can't action moderators, nobody actions themselves", async () => {
    await expect(suspendMember(db, mod.id, founder.id, "reason")).rejects.toMatchObject({ code: "forbidden" });
    await expect(suspendMember(db, founder.id, founder.id, "reason")).rejects.toMatchObject({ code: "forbidden" });
    const mod2 = await makeUser(db, { role: "moderator" });
    await expect(banMember(db, mod.id, mod2.id, { reason: "reason" })).rejects.toMatchObject({ code: "forbidden" });
    await suspendMember(db, founder.id, mod2.id, "reason"); // founders may act on moderators
    expect((await row(mod2.id)).status).toBe("suspended");
    expect((await row(founder.id)).status).toBe("active");
  });

  it("a suspended moderator loses power on the next call", async () => {
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, mod.id));
    await expect(warnMember(db, mod.id, member.id, "reason")).rejects.toMatchObject({ code: "forbidden" });
  });

  it("suspends and reinstates", async () => {
    await suspendMember(db, mod.id, member.id, "Repeated spam");
    expect((await row(member.id)).status).toBe("suspended");
    await expect(suspendMember(db, mod.id, member.id, "again")).rejects.toMatchObject({ code: "invalid" });
    await unsuspendMember(db, mod.id, member.id);
    expect((await row(member.id)).status).toBe("active");
    expect(await actions()).toEqual(expect.arrayContaining(["user.suspend", "user.unsuspend"]));
  });

  it("ban revokes open invites and penalizes the inviter on request", async () => {
    await db.insert(invites).values([
      { code: "PN-AAAA-AAAA", issuerId: member.id, expiresAt: new Date(Date.now() + 864e5) },
      { code: "PN-BBBB-BBBB", issuerId: member.id, status: "redeemed", expiresAt: new Date(Date.now() + 864e5) },
    ]);
    const res = await banMember(db, mod.id, member.id, { reason: "Spam ring", penalizeInviter: true });
    expect(res).toEqual({ revokedInvites: 1, inviterPenalized: true });
    expect((await row(member.id)).status).toBe("banned");
    const all = await db.select().from(invites);
    expect(all.find((i) => i.code === "PN-AAAA-AAAA")?.status).toBe("revoked");
    expect(all.find((i) => i.code === "PN-BBBB-BBBB")?.status).toBe("redeemed");
    expect((await row(inviter.id)).extraSlots).toBe(-1);
    const grants = await db.select().from(slotGrants).where(eq(slotGrants.userId, inviter.id));
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ delta: -1, grantedById: mod.id });
    const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "user.ban"));
    expect(log.meta).toMatchObject({ revokedInvites: 1, inviterPenalized: true });
  });

  it("ban without the penalty leaves the inviter's slots alone but tells them", async () => {
    await banMember(db, mod.id, member.id, { reason: "Terms violation" });
    expect((await row(inviter.id)).extraSlots).toBe(0);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, inviter.id));
    expect(n.data).toMatchObject({ action: "invitee_banned" });
  });

  it("never takes slots from a founder inviter", async () => {
    const invitee = await makeUser(db, { invitedById: founder.id });
    const res = await banMember(db, mod.id, invitee.id, { reason: "Abuse", penalizeInviter: true });
    expect(res.inviterPenalized).toBe(false);
    expect((await row(founder.id)).extraSlots).toBe(0);
  });

  it("a banned member can't be banned twice", async () => {
    await banMember(db, mod.id, member.id, { reason: "Abuse" });
    await expect(banMember(db, mod.id, member.id, { reason: "Abuse" })).rejects.toMatchObject({ code: "invalid" });
  });

  describe("name review", () => {
    const review = async (userId: string) =>
      (await db.insert(nameReviews).values({ userId, submittedName: "Alex Doe", providerNames: ["A. Doe"], reason: "provider_mismatch" }).returning())[0];

    it("approve activates a pending member who holds a verification", async () => {
      const pending = await makeUser(db, { status: "pending_verification", activatedAt: null, nameStatus: "pending" });
      await db.insert(verifications).values({ userId: pending.id, provider: "github", externalId: "1", handle: "x" });
      const r = await review(pending.id);
      await reviewName(db, mod.id, r.id, "approved");
      const u = await row(pending.id);
      expect(u).toMatchObject({ nameStatus: "approved", status: "active" });
      expect(u.activatedAt).not.toBeNull();
      await expect(reviewName(db, mod.id, r.id, "approved")).rejects.toMatchObject({ code: "conflict" });
    });

    it("reject suspends and notifies", async () => {
      const r = await review(member.id);
      await reviewName(db, mod.id, r.id, "rejected");
      expect(await row(member.id)).toMatchObject({ nameStatus: "rejected", status: "suspended" });
      const [n] = await db.select().from(notifications).where(eq(notifications.userId, member.id));
      expect(n.data).toMatchObject({ action: "name_rejected" });
      expect(await actions()).toContain("name.reject");
    });

    it("non staff cannot review", async () => {
      const r = await review(member.id);
      await expect(reviewName(db, inviter.id, r.id, "approved")).rejects.toMatchObject({ code: "forbidden" });
    });
  });
});
