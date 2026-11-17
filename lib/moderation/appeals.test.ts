import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/mod-fixtures";
import { appeals, auditLog, notifications, users } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { User } from "@/lib/db/schema";
import { APPEAL_MAX, appealBlock, getAccountStanding, listAppeals, resolveAppeal, submitAppeal } from "./appeals";
import { banMember, suspendMember } from "./members";

const TEXT = "I think this was a misunderstanding and I would like it looked at again.";

describe("appeals", () => {
  let db: Db;
  let founder: User;
  let mod: User;
  let member: User;

  beforeEach(async () => {
    db = await createTestDb();
    founder = await makeUser(db, { role: "founder" });
    mod = await makeUser(db, { role: "moderator" });
    member = await makeUser(db);
  });

  const status = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0].status;

  it("only suspended or removed members can appeal", async () => {
    await expect(submitAppeal(db, member.id, TEXT)).rejects.toMatchObject({ code: "forbidden" });
    await suspendMember(db, mod.id, member.id, "Repeated spam");
    const { id } = await submitAppeal(db, member.id, TEXT);
    const [row] = await db.select().from(appeals).where(eq(appeals.id, id));
    expect(row).toMatchObject({ userId: member.id, status: "pending", body: TEXT });
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "appeal.submit")))).toHaveLength(1);
  });

  it("validates length: at least a sentence, at most 2000 characters", async () => {
    await suspendMember(db, mod.id, member.id, "Repeated spam");
    await expect(submitAppeal(db, member.id, "please")).rejects.toMatchObject({ code: "invalid" });
    await expect(submitAppeal(db, member.id, "x".repeat(APPEAL_MAX + 1))).rejects.toMatchObject({ code: "invalid" });
    await submitAppeal(db, member.id, "x".repeat(APPEAL_MAX));
  });

  it("allows one pending appeal at a time, even when submitted together", async () => {
    await suspendMember(db, mod.id, member.id, "Repeated spam");
    const results = await Promise.allSettled([submitAppeal(db, member.id, TEXT), submitAppeal(db, member.id, TEXT)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(appeals).where(eq(appeals.userId, member.id))).toHaveLength(1);
  });

  it("rate limits: a day of quiet after a rejection, three a week", () => {
    const now = new Date("2026-03-10T12:00:00Z");
    const ago = (h: number) => new Date(now.getTime() - h * 3600_000);
    expect(appealBlock([], now)).toBeNull();
    expect(appealBlock([{ status: "pending", createdAt: ago(1), reviewedAt: null }], now)).toMatchObject({ code: "conflict" });
    expect(appealBlock([{ status: "rejected", createdAt: ago(30), reviewedAt: ago(2) }], now)).toMatchObject({ code: "rate_limited" });
    expect(appealBlock([{ status: "rejected", createdAt: ago(60), reviewedAt: ago(30) }], now)).toBeNull();
    const three = [60, 80, 100].map((h) => ({ status: "rejected" as const, createdAt: ago(h), reviewedAt: ago(h - 1) }));
    expect(appealBlock(three, now)).toMatchObject({ code: "rate_limited" });
  });

  it("shows the member what happened: suspension reasons yes, ban reasons never", async () => {
    await suspendMember(db, mod.id, member.id, "Repeated spam");
    const s = await getAccountStanding(db, { id: member.id, status: "suspended" });
    expect(s.notice).toMatchObject({ kind: "suspended", reason: "Repeated spam" });
    expect(s.notice.at).toBeInstanceOf(Date);
    expect(s.canAppeal).toBe(true);

    const other = await makeUser(db);
    await banMember(db, mod.id, other.id, { reason: "Internal: ring of accounts" });
    const b = await getAccountStanding(db, { id: other.id, status: "banned" });
    expect(b.notice).toMatchObject({ kind: "banned", reason: null });
    expect(b.canAppeal).toBe(true);
  });

  it("staff see the real reason and the dossier context in the list", async () => {
    await banMember(db, founder.id, member.id, { reason: "Internal: ring of accounts" });
    await submitAppeal(db, member.id, TEXT);
    const { pending, decided } = await listAppeals(db);
    expect(decided).toHaveLength(0);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ memberStatus: "banned", earlier: 0 });
    expect(pending[0].notice).toMatchObject({ kind: "banned", reason: "Internal: ring of accounts" });
    expect(pending[0].member?.handle).toBe(member.handle);
  });

  describe("deciding", () => {
    it("approve reinstates a suspended member, notifies, audits, and keeps the optional response", async () => {
      await suspendMember(db, mod.id, member.id, "Repeated spam");
      const { id } = await submitAppeal(db, member.id, TEXT);
      await resolveAppeal(db, mod.id, id, "approved", "Thanks for explaining.");
      expect(await status(member.id)).toBe("active");
      const [a] = await db.select().from(appeals).where(eq(appeals.id, id));
      expect(a).toMatchObject({ status: "approved", response: "Thanks for explaining.", reviewedById: mod.id });
      const notes = await db.select().from(notifications).where(eq(notifications.userId, member.id));
      expect(notes.some((n) => (n.data as { message?: string }).message === "Your appeal was approved and your account was reinstated.")).toBe(true);
      const actions = (await db.select().from(auditLog)).map((l) => l.action);
      expect(actions).toEqual(expect.arrayContaining(["appeal.approve", "user.unsuspend"]));
      await expect(resolveAppeal(db, mod.id, id, "approved")).rejects.toMatchObject({ code: "conflict" });
    });

    it("approve works with no response", async () => {
      await suspendMember(db, mod.id, member.id, "Repeated spam");
      const { id } = await submitAppeal(db, member.id, TEXT);
      await resolveAppeal(db, mod.id, id, "approved");
      expect((await db.select().from(appeals).where(eq(appeals.id, id)))[0].response).toBeNull();
    });

    it("reject needs a response the member can then read, and leaves them suspended", async () => {
      await suspendMember(db, mod.id, member.id, "Repeated spam");
      const { id } = await submitAppeal(db, member.id, TEXT);
      await expect(resolveAppeal(db, mod.id, id, "rejected", " ")).rejects.toMatchObject({ code: "invalid" });
      await resolveAppeal(db, mod.id, id, "rejected", "The posts were clear spam.");
      expect(await status(member.id)).toBe("suspended");
      const s = await getAccountStanding(db, { id: member.id, status: "suspended" });
      expect(s.appeals[0]).toMatchObject({ status: "rejected", response: "The posts were clear spam." });
      expect(s.canAppeal).toBe(false); // a day of quiet after a decision
      expect(s.blocked).toMatch(/wait a day/i);
      expect((await db.select().from(auditLog)).map((l) => l.action)).toContain("appeal.reject");
    });

    it("appeals from banned members are decided by administrators, and lift the ban", async () => {
      await banMember(db, founder.id, member.id, { reason: "Abuse" });
      const { id } = await submitAppeal(db, member.id, TEXT);
      await expect(resolveAppeal(db, mod.id, id, "approved")).rejects.toMatchObject({ code: "forbidden" });
      await expect(resolveAppeal(db, mod.id, id, "rejected", "Not now.")).rejects.toMatchObject({ code: "forbidden" });
      await resolveAppeal(db, founder.id, id, "approved", "Welcome back.");
      expect(await status(member.id)).toBe("active");
      expect((await db.select().from(auditLog)).map((l) => l.action)).toEqual(expect.arrayContaining(["user.unban", "appeal.approve"]));
    });

    it("moderators can't decide appeals about moderators, and non staff can't decide at all", async () => {
      const mod2 = await makeUser(db, { role: "moderator" });
      await suspendMember(db, founder.id, mod2.id, "Misuse of tools");
      const { id } = await submitAppeal(db, mod2.id, TEXT);
      await expect(resolveAppeal(db, mod.id, id, "approved")).rejects.toMatchObject({ code: "forbidden" });
      await expect(resolveAppeal(db, member.id, id, "approved")).rejects.toMatchObject({ code: "forbidden" });
      await resolveAppeal(db, founder.id, id, "approved");
      expect(await status(mod2.id)).toBe("active");
    });
  });
});
