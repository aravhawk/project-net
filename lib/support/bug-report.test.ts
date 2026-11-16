import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/mod-fixtures";
import { auditLog, rateLimits, type User } from "@/lib/db/schema";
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

  /** Put a counter at its maximum for the current window, as if that many requests had already been accepted. */
  const fill = async (action: keyof typeof LIMITS, key: string, count: number = LIMITS[action].max) => {
    const { windowSec } = LIMITS[action];
    const windowStart = new Date(Math.floor(Date.now() / 1000 / windowSec) * windowSec * 1000);
    await db.insert(rateLimits).values({ key: `${action}:${key}`, windowStart, count });
  };
  const report = (userId: string, n = 0) => submitBugReport(db, userId, { summary: `Problem ${n}`, details: DETAILS });

  it("allows a short burst, then asks the member to wait, without affecting other members", async () => {
    const other = await makeUser(db);
    for (let i = 0; i < LIMITS.bugReportBurst.max; i++) await report(member.id, i);
    await expect(report(member.id, 99)).rejects.toMatchObject({ code: "rate_limited", message: expect.stringContaining("wait a while") });
    await expect(report(other.id)).resolves.toBeDefined();
    expect(await rows()).toHaveLength(LIMITS.bugReportBurst.max + 1);
  });

  it("caps a member's day, and says so", async () => {
    await fill("bugReport", member.id);
    await expect(report(member.id)).rejects.toMatchObject({ code: "rate_limited", message: expect.stringContaining("today's limit") });
    expect(await rows()).toHaveLength(0);
  });

  it("caps the whole network's day, so many accounts cannot add up to a flood", async () => {
    await fill("bugReportAll", "all");
    await expect(report(member.id)).rejects.toMatchObject({ code: "rate_limited", message: expect.stringContaining("a lot of reports") });
    expect(await rows()).toHaveLength(0);
  });

  it("a member who is over their own limit does not use up the shared budget", async () => {
    await fill("bugReport", member.id);
    for (let i = 0; i < 20; i++) await report(member.id, i).catch(() => undefined);
    const [shared] = await db.select().from(rateLimits).where(eq(rateLimits.key, "bugReportAll:all"));
    expect(shared).toBeUndefined();
  });

  it("admits exactly the allowed number when many requests arrive at the same moment", async () => {
    const results = await Promise.allSettled(Array.from({ length: 200 }, (_, i) => report(member.id, i)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(LIMITS.bugReportBurst.max);
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(refused).toHaveLength(200 - LIMITS.bugReportBurst.max);
    expect(refused.every((r) => (r.reason as { code?: string }).code === "rate_limited")).toBe(true);
    expect(await rows()).toHaveLength(LIMITS.bugReportBurst.max);
  });

  it("holds the network cap when many different members send at the same moment", async () => {
    await fill("bugReportAll", "all", LIMITS.bugReportAll.max - 2);
    const members = await Promise.all(Array.from({ length: 12 }, () => makeUser(db)));
    const results = await Promise.allSettled(members.map((m) => report(m.id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await rows()).toHaveLength(2);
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
