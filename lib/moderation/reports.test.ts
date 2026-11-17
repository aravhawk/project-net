import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeEntry, makeUser } from "@/test/mod-fixtures";
import { auditLog, entries, flags, notifications, users } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { User } from "@/lib/db/schema";
import { reportMember, resolveUserReports } from "./reports";
import { getMemberDossier, listFlagGroups, listMemberReports, modCounts } from "./queries";

describe("member reports", () => {
  let db: Db;
  let founder: User;
  let mod: User;
  let subject: User;
  let a: User;
  let b: User;

  beforeEach(async () => {
    db = await createTestDb();
    founder = await makeUser(db, { role: "founder" });
    mod = await makeUser(db, { role: "moderator" });
    subject = await makeUser(db, { invitedById: founder.id });
    [a, b] = await Promise.all([makeUser(db), makeUser(db)]);
  });

  const open = () => db.select().from(flags).where(and(eq(flags.targetType, "user"), eq(flags.targetId, subject.id)));

  it("records a report with impersonation as a reason, and audits it", async () => {
    await reportMember(db, a.id, { targetId: subject.id, reason: "impersonation", detail: "Uses another person's name" });
    const [f] = await open();
    expect(f).toMatchObject({ reason: "impersonation", userId: a.id, weight: 1, detail: "Uses another person's name" });
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "flag.create")))[0]).toMatchObject({ targetType: "user", targetId: subject.id });
  });

  it("never hides or changes anything, however many report", async () => {
    const entry = await makeEntry(db, subject.id);
    const crowd = await Promise.all(Array.from({ length: 5 }, () => makeUser(db)));
    for (const u of crowd) await reportMember(db, u.id, { targetId: subject.id, reason: "abuse" });
    expect((await db.select().from(users).where(eq(users.id, subject.id)))[0].status).toBe("active");
    expect((await db.select().from(entries).where(eq(entries.id, entry.id)))[0].hiddenAt).toBeNull();
    expect(await db.select().from(notifications).where(eq(notifications.userId, subject.id))).toHaveLength(0);
  });

  it("rejects self reports, duplicates, unknown, banned and deleted members, and inactive reporters", async () => {
    await expect(reportMember(db, a.id, { targetId: a.id, reason: "spam" })).rejects.toMatchObject({ code: "forbidden" });
    await reportMember(db, a.id, { targetId: subject.id, reason: "spam" });
    await expect(reportMember(db, a.id, { targetId: subject.id, reason: "spam" })).rejects.toMatchObject({ code: "duplicate" });
    await expect(reportMember(db, a.id, { targetId: crypto.randomUUID(), reason: "spam" })).rejects.toMatchObject({ code: "not_found" });
    const banned = await makeUser(db, { status: "banned" });
    const gone = await makeUser(db, { status: "deleted" });
    await expect(reportMember(db, b.id, { targetId: banned.id, reason: "spam" })).rejects.toMatchObject({ code: "not_found" });
    await expect(reportMember(db, b.id, { targetId: gone.id, reason: "spam" })).rejects.toMatchObject({ code: "not_found" });
    const suspended = await makeUser(db, { status: "suspended" });
    await expect(reportMember(db, suspended.id, { targetId: subject.id, reason: "spam" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(reportMember(db, b.id, { targetId: subject.id, reason: "nonsense" as never })).rejects.toMatchObject({ code: "invalid" });
  });

  it("weights lineage at zero, like content flags", async () => {
    await reportMember(db, founder.id, { targetId: subject.id, reason: "spam" }); // the subject's inviter
    expect((await open())[0].weight).toBe(0);
  });

  it("groups per member in the queue, apart from content flags, with the heaviest first", async () => {
    const other = await makeUser(db);
    await reportMember(db, a.id, { targetId: subject.id, reason: "impersonation" });
    await reportMember(db, b.id, { targetId: subject.id, reason: "abuse", detail: "Harassing me" });
    await reportMember(db, a.id, { targetId: other.id, reason: "spam" });
    const groups = await listMemberReports(db);
    expect(groups.map((g) => g.memberId)).toEqual([subject.id, other.id]);
    expect(groups[0]).toMatchObject({ weight: 2, status: "active", role: "member" });
    expect(groups[0].reports.map((r) => r.reason)).toEqual(["impersonation", "abuse"]);
    expect(groups[0].member?.handle).toBe(subject.handle);
    expect(await listFlagGroups(db)).toHaveLength(0);
    expect((await modCounts(db)).flags).toBe(2);
    expect((await getMemberDossier(db, subject.handle))?.openReports).toBe(2);
  });

  describe("resolving", () => {
    beforeEach(async () => {
      await reportMember(db, a.id, { targetId: subject.id, reason: "abuse" });
      await reportMember(db, b.id, { targetId: subject.id, reason: "spam" });
    });

    it("dismiss closes every report as dismissed and changes nothing", async () => {
      await resolveUserReports(db, mod.id, subject.id, { kind: "dismiss" });
      expect((await open()).every((f) => f.outcome === "dismissed" && f.resolvedById === mod.id)).toBe(true);
      expect((await db.select().from(users).where(eq(users.id, subject.id)))[0].status).toBe("active");
      expect(await listMemberReports(db)).toHaveLength(0);
      await expect(resolveUserReports(db, mod.id, subject.id, { kind: "dismiss" })).rejects.toMatchObject({ code: "conflict" });
    });

    it("warn notifies the member and closes the reports as upheld, atomically", async () => {
      await expect(resolveUserReports(db, mod.id, subject.id, { kind: "warn", reason: " " })).rejects.toMatchObject({ code: "invalid" });
      expect((await open()).every((f) => f.resolvedAt === null)).toBe(true);
      await resolveUserReports(db, mod.id, subject.id, { kind: "warn", reason: "Please stop." });
      expect((await open()).every((f) => f.outcome === "upheld")).toBe(true);
      const [n] = await db.select().from(notifications).where(eq(notifications.userId, subject.id));
      expect(n.data).toMatchObject({ action: "warning" });
    });

    it("suspend suspends and closes as upheld; a second suspend rolls back with the reports still open", async () => {
      await resolveUserReports(db, mod.id, subject.id, { kind: "suspend", reason: "Impersonation" });
      expect((await db.select().from(users).where(eq(users.id, subject.id)))[0].status).toBe("suspended");
      const c = await makeUser(db);
      await reportMember(db, c.id, { targetId: subject.id, reason: "other" });
      await expect(resolveUserReports(db, mod.id, subject.id, { kind: "suspend", reason: "Again" })).rejects.toMatchObject({ code: "invalid" });
      expect((await open()).filter((f) => f.resolvedAt === null)).toHaveLength(1);
      await resolveUserReports(db, mod.id, subject.id, { kind: "resolve" });
      expect((await open()).filter((f) => f.resolvedAt === null)).toHaveLength(0);
    });

    it("moderators can't act on moderators or administrators; administrators can't be actioned but can be reviewed by another administrator", async () => {
      const mod2 = await makeUser(db, { role: "moderator" });
      await reportMember(db, a.id, { targetId: mod2.id, reason: "abuse" });
      await expect(resolveUserReports(db, mod.id, mod2.id, { kind: "dismiss" })).rejects.toMatchObject({ code: "forbidden" });
      await expect(resolveUserReports(db, mod.id, mod2.id, { kind: "suspend", reason: "Not allowed" })).rejects.toMatchObject({ code: "forbidden" });
      await resolveUserReports(db, founder.id, mod2.id, { kind: "warn", reason: "Careful." });

      const founder2 = await makeUser(db, { role: "founder" });
      await reportMember(db, a.id, { targetId: founder2.id, reason: "impersonation" });
      await expect(resolveUserReports(db, founder.id, founder2.id, { kind: "suspend", reason: "Not allowed" })).rejects.toMatchObject({ code: "forbidden" });
      await expect(resolveUserReports(db, mod.id, founder2.id, { kind: "dismiss" })).rejects.toMatchObject({ code: "forbidden" });
      await resolveUserReports(db, founder.id, founder2.id, { kind: "dismiss" });
      await reportMember(db, b.id, { targetId: founder.id, reason: "spam" });
      await expect(resolveUserReports(db, founder.id, founder.id, { kind: "dismiss" })).rejects.toMatchObject({ code: "forbidden" });
    });

    it("requires staff", async () => {
      await expect(resolveUserReports(db, a.id, subject.id, { kind: "dismiss" })).rejects.toMatchObject({ code: "forbidden" });
    });
  });
});
