import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentAuthorizations, agentRequests, agentRuns, usageLedger, users } from "@/lib/db/schema";
import { ensureLedger, getAllowance, periodOf, periodTotals, toMemberPct } from "./ledger";
import { MEMBER_MONTHLY_PCT, POOL_BASE_LIMIT_PCT } from "./limits";
import { authorizeRequest, pruneAuthorizations, recordRequest } from "./metering";
import { createRun } from "./runs";
import { getUsageSummary } from "./usage-summary";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

const NOW = new Date("2026-11-18T15:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const tokens = { in: 100, out: 50, cacheRead: 400, cacheWrite: 10 };

async function startRun(userId: string) {
  const run = await createRun(db, userId, { agent: "ship_it", prompt: "a study timer that roasts you" }, NOW);
  await db.update(agentRuns).set({ status: "running", startedAt: NOW }).where(eq(agentRuns.id, run.id));
  return run;
}

const grantedTotal = async () => (await db.select().from(usageLedger)).reduce((sum, r) => sum + r.grantedPct, 0);

describe("the pool's base allocation (#22)", () => {
  it("gives members their full grant until forty fill the pool less its reserve, then nothing, never touching the reserve", async () => {
    const members = await Promise.all(Array.from({ length: 42 }, () => makeUser(db)));
    for (const m of members) await ensureLedger(db, m.id, NOW);
    const rows = await db.select().from(usageLedger);
    expect(rows.filter((r) => r.grantedPct === MEMBER_MONTHLY_PCT)).toHaveLength(40);
    expect(rows.filter((r) => r.grantedPct === 0)).toHaveLength(2);
    expect(await grantedTotal()).toBeLessThanOrEqual(POOL_BASE_LIMIT_PCT);
  });

  it("holds when many members first spend at once", async () => {
    const members = await Promise.all(Array.from({ length: 45 }, () => makeUser(db)));
    await Promise.all(members.map((m) => ensureLedger(db, m.id, NOW)));
    expect(await grantedTotal()).toBeCloseTo(POOL_BASE_LIMIT_PCT, 6);
  });

  it("gives the last member what is left, counts each month on its own, and keeps bonus out of the allocation", async () => {
    const first = await makeUser(db);
    await ensureLedger(db, first.id, NOW);
    await db.update(usageLedger).set({ grantedPct: POOL_BASE_LIMIT_PCT - 1, bonusPct: 0.5 }).where(eq(usageLedger.userId, first.id));
    const second = await makeUser(db);
    expect((await ensureLedger(db, second.id, NOW)).grantedPct).toBeCloseTo(1, 6);
    const third = await makeUser(db);
    expect((await ensureLedger(db, third.id, NOW)).grantedPct).toBe(0);
    expect((await ensureLedger(db, third.id, new Date(NOW.getTime() + 31 * DAY))).grantedPct).toBe(MEMBER_MONTHLY_PCT);
  });

  it("stops a member with no grant from starting a build, and says why", async () => {
    const member = await makeUser(db);
    await ensureLedger(db, member.id, NOW);
    await db.update(usageLedger).set({ grantedPct: 0 }).where(eq(usageLedger.userId, member.id));
    await expect(createRun(db, member.id, { agent: "ship_it", prompt: "a timer" }, NOW)).rejects.toMatchObject({ code: "usage_spent", message: expect.stringContaining("given out to other members") });
  });
});

describe("calls in flight near a cap (#23)", () => {
  async function nearTheMonthlyCap() {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await ensureLedger(db, user.id, NOW);
    await db.update(usageLedger).set({ usedPct: MEMBER_MONTHLY_PCT - 0.03 }).where(eq(usageLedger.userId, user.id));
    return { user, run };
  }

  it("lets only as many calls run at once as the remaining allowance can cover", async () => {
    const { run } = await nearTheMonthlyCap();
    const results = await Promise.all(["call-0001-aaaa", "call-0002-bbbb", "call-0003-cccc", "call-0004-dddd", "call-0005-eeee"].map((callId) => authorizeRequest(db, run.id, "build", NOW, callId)));
    expect(results.filter((r) => r.allowed)).toHaveLength(2);
    expect(results.filter((r) => !r.allowed).every((r) => !r.allowed && r.reason === "month")).toBe(true);
    expect(await db.select().from(agentAuthorizations)).toHaveLength(2);
  });

  it("frees the room again when a call's usage is reported, and charges only what was reported", async () => {
    const { user, run } = await nearTheMonthlyCap();
    expect(await authorizeRequest(db, run.id, "build", NOW, "call-0001-aaaa")).toMatchObject({ allowed: true });
    expect(await authorizeRequest(db, run.id, "build", NOW, "call-0002-bbbb")).toMatchObject({ allowed: true });
    expect(await authorizeRequest(db, run.id, "build", NOW, "call-0003-cccc")).toMatchObject({ allowed: false });
    await recordRequest(db, { runId: run.id, callId: "call-0001-aaaa", role: "build", model: "m", usagePct: 0.004, tokens }, NOW);
    expect(await authorizeRequest(db, run.id, "build", NOW, "call-0003-cccc")).toMatchObject({ allowed: true });
    expect((await getAllowance(db, user.id, NOW)).usedPct).toBeCloseTo(MEMBER_MONTHLY_PCT - 0.03 + 0.004, 6);
  });

  it("stops counting a call that never reported after ten minutes, and prunes its record after two weeks", async () => {
    const { run } = await nearTheMonthlyCap();
    await authorizeRequest(db, run.id, "build", NOW, "call-0001-aaaa");
    await authorizeRequest(db, run.id, "build", NOW, "call-0002-bbbb");
    const later = new Date(NOW.getTime() + 11 * 60 * 1000);
    expect(await authorizeRequest(db, run.id, "build", later, "call-0003-cccc")).toMatchObject({ allowed: true });
    expect(await pruneAuthorizations(db, new Date(NOW.getTime() + 13 * DAY))).toBe(0);
    expect(await pruneAuthorizations(db, new Date(NOW.getTime() + 15 * DAY))).toBe(3);
  });

  it("does not limit a member who is far from every cap", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    for (let i = 0; i < 20; i += 1) expect(await authorizeRequest(db, run.id, "build", NOW, `call-${String(i).padStart(4, "0")}-zzzz`)).toMatchObject({ allowed: true });
  });
});

describe("a report that arrives after its build was deleted (#21, #24)", () => {
  it("is still charged to the member, with the kind of build kept on the call", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    expect(await authorizeRequest(db, run.id, "build", NOW, "call-0001-aaaa")).toMatchObject({ allowed: true });
    await db.delete(agentRuns).where(eq(agentRuns.id, run.id));

    const result = await recordRequest(db, { runId: run.id, callId: "call-0001-aaaa", role: "build", model: "m", usagePct: 0.05, tokens }, NOW);
    expect(result).toMatchObject({ duplicate: false, usagePct: 0.05 });
    expect((await getAllowance(db, user.id, NOW)).usedPct).toBeCloseTo(0.05, 6);
    const [member] = await db.select({ t: users.lifetimeTokens }).from(users).where(eq(users.id, user.id));
    expect(member.t).toBe(560);
    expect(await db.select().from(agentAuthorizations)).toHaveLength(0);
    expect((await db.select().from(agentRequests))[0]).toMatchObject({ userId: user.id, agent: "ship_it" });

    const summary = await getUsageSummary(db, user.id, NOW);
    expect(summary.perAgent).toEqual([{ agent: "ship_it", runs: 1, usedPct: 0.05 }]);
    expect(await recordRequest(db, { runId: run.id, callId: "call-0001-aaaa", role: "build", model: "m", usagePct: 0.05, tokens }, NOW)).toBeNull();
  });

  it("is dropped when nothing says whose it was", async () => {
    expect(await recordRequest(db, { runId: "00000000-0000-4000-8000-000000000000", callId: "call-0009-zzzz", role: "build", model: "m", usagePct: 1, tokens })).toBeNull();
  });

  it("keeps the breakdown of a deleted build that had no authorization, by the kind stored on its calls", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await recordRequest(db, { runId: run.id, callId: "call-0001-aaaa", role: "build", model: "m", usagePct: 0.1, tokens }, NOW);
    await db.delete(agentRuns).where(eq(agentRuns.id, run.id));
    expect((await getUsageSummary(db, user.id, NOW)).perAgent).toEqual([{ agent: "ship_it", runs: 1, usedPct: 0.1 }]);
  });
});

describe("when the week recovers (#43)", () => {
  const charge = (userId: string, runId: string, pct: number, at: Date, n: number) =>
    db.insert(agentRequests).values({ userId, runId, callId: `call-${n}-xxxxxx`, model: "m", role: "build", usagePct: pct, unreported: pct === 0, createdAt: at });

  it("ignores a free call that is the oldest", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await ensureLedger(db, user.id, NOW);
    await charge(user.id, run.id, 0, new Date(NOW.getTime() - 6 * DAY), 1);
    await charge(user.id, run.id, 1.2, new Date(NOW.getTime() - 3 * DAY), 2);
    const allowance = await getAllowance(db, user.id, NOW);
    expect(allowance.blocked).toBe("week");
    expect(allowance.weeklyFreesAt?.toISOString()).toBe(new Date(NOW.getTime() + 4 * DAY).toISOString());
  });

  it("waits for as many old charges as it takes to get under the cap", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await ensureLedger(db, user.id, NOW);
    const [a, b, c] = [6, 4, 2].map((d) => new Date(NOW.getTime() - d * DAY));
    await charge(user.id, run.id, 0.05, a, 1);
    await charge(user.id, run.id, 0.6, b, 2);
    await charge(user.id, run.id, 0.6, c, 3);
    const allowance = await getAllowance(db, user.id, NOW);
    expect(allowance.blocked).toBe("week");
    expect(allowance.weeklyFreesAt?.toISOString()).toBe(new Date(b.getTime() + 7 * DAY).toISOString());
    expect((await getAllowance(db, user.id, new Date(b.getTime() + 7 * DAY + 1000))).blocked).toBeNull();
  });

  it("is the oldest charge's end when the member is under the cap, and null with no charges", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    expect((await getAllowance(db, user.id, NOW)).weeklyFreesAt).toBeNull();
    const at = new Date(NOW.getTime() - 2 * DAY);
    await charge(user.id, run.id, 0.1, at, 1);
    expect((await getAllowance(db, user.id, NOW)).weeklyFreesAt?.toISOString()).toBe(new Date(at.getTime() + 7 * DAY).toISOString());
  });
});

describe("one denominator for a run's share of the month (#42)", () => {
  it("uses the month's grant plus bonus wherever the percentage is shown", async () => {
    const user = await makeUser(db);
    await ensureLedger(db, user.id, NOW);
    await db.update(usageLedger).set({ bonusPct: 0.5 }).where(eq(usageLedger.userId, user.id));
    const basis = await periodTotals(db, user.id, [periodOf(NOW), "2026-10"]);
    expect(basis(NOW)).toBeCloseTo(2.75, 6);
    expect(basis(new Date("2026-10-05T00:00:00Z"))).toBe(MEMBER_MONTHLY_PCT);
    expect(toMemberPct(0.225, basis(NOW))).toBeCloseTo(8.18, 2);
    expect(toMemberPct(0.225, MEMBER_MONTHLY_PCT)).toBeCloseTo(10, 6);
    expect((await getUsageSummary(db, user.id, NOW)).basisFor(NOW)).toBeCloseTo(2.75, 6);
  });
});
