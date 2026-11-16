import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/mod-fixtures";
import { auditLog, type User } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import { LIMITS } from "@/lib/rate-limit";
import { bugReportEmail, submitBugReport } from "./bug-report";
import { BUG_DETAILS_MAX, BUG_SUMMARY_MAX, BUG_WHERE_MAX } from "./limits";

const DETAILS = "I opened the invitations page, pressed Send, and nothing happened.";

describe("bug reports", () => {
  let db: Db;
  let member: User;
  const rows = () => db.select().from(auditLog).where(eq(auditLog.action, "bug.report"));

  beforeEach(async () => {
    db = await createTestDb();
    member = await makeUser(db);
  });

  it("saves the report as a bug.report audit entry by the reporter", async () => {
    const out = await submitBugReport(db, member.id, { summary: "  Send does nothing ", details: DETAILS, where: "/invites", userAgent: "TestBrowser/1.0" });
    expect(out.summary).toBe("Send does nothing");
    const [row] = await rows();
    expect(row.actorId).toBe(member.id);
    expect(row.meta).toEqual({ summary: "Send does nothing", details: DETAILS, where: "/invites", userAgent: "TestBrowser/1.0" });
  });

  it("stores empty optional fields as null", async () => {
    await submitBugReport(db, member.id, { summary: "Send does nothing", details: DETAILS });
    expect((await rows())[0].meta).toMatchObject({ where: null, userAgent: null });
  });

  it("validates lengths with readable errors and stores nothing", async () => {
    const ok = { summary: "Send does nothing", details: DETAILS };
    await expect(submitBugReport(db, member.id, { ...ok, summary: "hi" })).rejects.toMatchObject({ code: "invalid" });
    await expect(submitBugReport(db, member.id, { ...ok, summary: "x".repeat(BUG_SUMMARY_MAX + 1) })).rejects.toMatchObject({ code: "invalid" });
    await expect(submitBugReport(db, member.id, { ...ok, details: "broken" })).rejects.toMatchObject({ code: "invalid" });
    await expect(submitBugReport(db, member.id, { ...ok, details: "x".repeat(BUG_DETAILS_MAX + 1) })).rejects.toMatchObject({ code: "invalid" });
    await expect(submitBugReport(db, member.id, { ...ok, where: "x".repeat(BUG_WHERE_MAX + 1) })).rejects.toMatchObject({ code: "invalid" });
    expect(await rows()).toHaveLength(0);
  });

  it("removes characters Postgres cannot store and keeps the title on one line", async () => {
    await submitBugReport(db, member.id, { summary: "Send\ndoes\u0000 nothing", details: `${DETAILS}\u0000\r\nSecond line` });
    const meta = (await rows())[0].meta as { summary: string; details: string };
    expect(meta.summary).toBe("Send does nothing");
    expect(meta.details).toBe(`${DETAILS}\nSecond line`);
  });

  it("limits how many reports one member can send in a day, per member", async () => {
    const other = await makeUser(db);
    for (let i = 0; i < LIMITS.bugReport.max; i++) await submitBugReport(db, member.id, { summary: `Problem ${i}`, details: DETAILS });
    await expect(submitBugReport(db, member.id, { summary: "One too many", details: DETAILS })).rejects.toMatchObject({ code: "rate_limited" });
    await expect(submitBugReport(db, other.id, { summary: "Different member", details: DETAILS })).resolves.toBeDefined();
    expect(await rows()).toHaveLength(LIMITS.bugReport.max + 1);
  });

  it("builds a one line subject and escapes the report in the HTML part", () => {
    const mail = bugReportEmail(
      "help@example.org",
      { summary: "Broken <b>page</b>", details: "It says <script>alert(1)</script>", where: "/invites", userAgent: "TestBrowser/1.0" },
      { legalName: "Test Person", handle: "testperson", memberNo: "0042" },
    );
    expect(mail.to).toBe("help@example.org");
    expect(mail.subject).toBe("Bug report: Broken <b>page</b>");
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toContain("From: Test Person (@testperson, member 0042)");
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
  });
});
