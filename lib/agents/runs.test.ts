import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentRequests, agentRuns, users } from "@/lib/db/schema";
import { getAllowance } from "./ledger";
import { authorizeRequest, poolIsBusy, recordRequest } from "./metering";
import { cancelRun, createRun, getQueueInfo, getRun, ingestEvents, readEvents } from "./runs";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

const OFF_PEAK = new Date("2026-11-18T15:00:00Z");
const PEAK = new Date("2026-11-17T07:00:00Z");
const tokens = { in: 100, out: 50, cacheRead: 400, cacheWrite: 10 };

async function startRun(userId: string, now = OFF_PEAK) {
  const run = await createRun(db, userId, { agent: "ship_it", prompt: "a study timer that roasts you" }, now);
  await db.update(agentRuns).set({ status: "running", startedAt: now }).where(eq(agentRuns.id, run.id));
  return run;
}

describe("createRun", () => {
  it("queues a run with an estimate and a title", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "  a study timer  " }, OFF_PEAK);
    expect(run).toMatchObject({ status: "queued", prompt: "a study timer", title: "a study timer", peak: false, scheduledFor: null });
    expect(run.estimateLowPct).toBeCloseTo(0.0675);
    expect(run.estimateHighPct).toBeCloseTo(0.135);
  });

  it("marks peak runs and waits for off-peak when asked", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", offPeak: true }, PEAK);
    expect(run.peak).toBe(true);
    expect(run.scheduledFor?.toISOString()).toBe("2026-11-17T10:00:00.000Z");
  });

  it("refuses empty prompts, inactive members and a third active run", async () => {
    const user = await makeUser(db);
    await expect(createRun(db, user.id, { agent: "ship_it", prompt: " " }, OFF_PEAK)).rejects.toThrow("Say what it should do.");
    const suspended = await makeUser(db, { status: "suspended" });
    await expect(createRun(db, suspended.id, { agent: "ship_it", prompt: "a timer" }, OFF_PEAK)).rejects.toMatchObject({ code: "forbidden" });
    await createRun(db, user.id, { agent: "ship_it", prompt: "one" }, OFF_PEAK);
    await createRun(db, user.id, { agent: "ship_it", prompt: "two" }, OFF_PEAK);
    await expect(createRun(db, user.id, { agent: "ship_it", prompt: "three" }, OFF_PEAK)).rejects.toMatchObject({ code: "too_many_active" });
  });

  it("refuses when the month is spent", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await recordRequest(db, { runId: run.id, role: "build", model: "m", usagePct: 2.25, tokens }, OFF_PEAK);
    await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, run.id));
    await expect(createRun(db, user.id, { agent: "ship_it", prompt: "again" }, OFF_PEAK)).rejects.toMatchObject({ code: "usage_spent" });
  });

  it("keeps runs private to their owner", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const run = await createRun(db, a.id, { agent: "ship_it", prompt: "a timer" }, OFF_PEAK);
    expect(await getRun(db, b.id, run.id)).toBeNull();
    await expect(cancelRun(db, b.id, run.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("metering", () => {
  it("debits the run, the ledger and the lifetime tokens together", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await recordRequest(db, { runId: run.id, role: "plan", model: "glm-5.3", usagePct: 0.02, tokens }, OFF_PEAK);
    await recordRequest(db, { runId: run.id, role: "build", model: "deepseek-v4.1-flash", usagePct: 0.01, tokens }, OFF_PEAK);
    const [updated] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(updated.usagePct).toBeCloseTo(0.03);
    expect(updated.tokensCacheRead).toBe(800);
    const allowance = await getAllowance(db, user.id, OFF_PEAK);
    expect(allowance.usedPct).toBeCloseTo(0.03);
    expect(allowance.leftPct).toBeCloseTo(100 - (0.03 / 2.25) * 100);
    const [member] = await db.select({ t: users.lifetimeTokens }).from(users).where(eq(users.id, user.id));
    expect(member.t).toBe(2 * 560);
  });

  it("estimates a call that came back without an allowance and marks it", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    const result = await recordRequest(db, { runId: run.id, role: "build", model: "m", usagePct: null, tokens }, OFF_PEAK);
    expect(result).toMatchObject({ estimated: true, usagePct: 0.0025 });
    const [row] = await db.select().from(agentRequests);
    expect(row.estimated).toBe(true);
  });

  it("ignores an unknown run", async () => {
    expect(await recordRequest(db, { runId: "00000000-0000-4000-8000-000000000000", role: "build", model: "m", usagePct: 1, tokens })).toBeNull();
  });

  it("stops a member at the weekly cap before the monthly one", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await recordRequest(db, { runId: run.id, role: "build", model: "m", usagePct: 1.2, tokens }, OFF_PEAK);
    const allowance = await getAllowance(db, user.id, OFF_PEAK);
    expect(allowance.weeklyCapPct).toBeCloseTo(1.125);
    expect(allowance.blocked).toBe("week");
    expect(await authorizeRequest(db, run.id, "build", OFF_PEAK)).toMatchObject({ allowed: false, reason: "week" });
    const later = new Date(OFF_PEAK.getTime() + 8 * 24 * 60 * 60 * 1000);
    expect((await getAllowance(db, user.id, later)).blocked).toBeNull();
  });

  it("authorizes active runs with the role's route and refuses finished ones", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    expect(await authorizeRequest(db, run.id, "plan", OFF_PEAK)).toMatchObject({ allowed: true, route: { model: "glm-5.3" } });
    await cancelRun(db, user.id, run.id);
    expect(await authorizeRequest(db, run.id, "plan", OFF_PEAK)).toMatchObject({ allowed: false, reason: "run_ended" });
  });

  it("flags a busy pool above 16 percent in five hours", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    expect(await poolIsBusy(db, OFF_PEAK)).toBe(false);
    await recordRequest(db, { runId: run.id, role: "build", model: "m", usagePct: 16.5, tokens }, OFF_PEAK);
    expect(await poolIsBusy(db, OFF_PEAK)).toBe(true);
    expect(await poolIsBusy(db, new Date(OFF_PEAK.getTime() + 6 * 60 * 60 * 1000))).toBe(false);
  });
});

describe("events", () => {
  it("numbers events in order, tracks steps and the plan, and finishes the run", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await ingestEvents(db, run.id, [
      { kind: "plan", steps: [{ id: "1", title: "Scaffold" }] },
      { kind: "tool", callId: "a", tool: "bash", label: "Install", state: "running" },
    ]);
    await ingestEvents(db, run.id, [
      { kind: "tool", callId: "a", tool: "bash", label: "Install", state: "done" },
      { kind: "tool", callId: "b", tool: "write", label: "Write App.tsx", state: "failed", error: "x" },
    ]);
    const result = await ingestEvents(db, run.id, [{ kind: "done", liveUrl: "https://study.example.com/" }]);
    expect(result).toEqual({ accepted: 1, finished: true });
    const [done] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(done).toMatchObject({ status: "done", stepCount: 2, liveUrl: "https://study.example.com/" });
    expect(done.plan?.steps).toHaveLength(1);
    expect(done.finishedAt).not.toBeNull();
    const stored = await readEvents(db, run.id);
    expect(stored.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await readEvents(db, run.id, 3)).map((e) => e.seq)).toEqual([4, 5]);
    expect(stored[1].event).toMatchObject({ kind: "tool", callId: "a" });
  });

  it("drops events for queued, cancelled and finished runs", async () => {
    const user = await makeUser(db);
    const queued = await createRun(db, user.id, { agent: "ship_it", prompt: "a timer" }, OFF_PEAK);
    expect(await ingestEvents(db, queued.id, [{ kind: "status", verb: "Planning" }])).toEqual({ accepted: 0, finished: false });
    const run = await startRun(user.id);
    await cancelRun(db, user.id, run.id);
    expect(await ingestEvents(db, run.id, [{ kind: "status", verb: "Planning" }])).toEqual({ accepted: 0, finished: false });
  });

  it("fails the run on an error event and pauses and resumes on needs_input", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await ingestEvents(db, run.id, [{ kind: "needs_input", question: "Which color?" }]);
    expect((await getRun(db, user.id, run.id))?.status).toBe("needs_input");
    await ingestEvents(db, run.id, [{ kind: "status", verb: "Writing" }]);
    expect((await getRun(db, user.id, run.id))?.status).toBe("running");
    await ingestEvents(db, run.id, [{ kind: "error", message: "The build kept failing." }]);
    expect(await getRun(db, user.id, run.id)).toMatchObject({ status: "failed", error: "The build kept failing." });
  });
});

describe("queue info", () => {
  it("counts the runs ahead and flags high load when every place is taken", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const first = await createRun(db, a.id, { agent: "ship_it", prompt: "first" }, OFF_PEAK);
    const second = await createRun(db, b.id, { agent: "ship_it", prompt: "second" }, new Date(OFF_PEAK.getTime() + 1000));
    expect((await getQueueInfo(db, first, OFF_PEAK))?.position).toBe(1);
    const info = await getQueueInfo(db, second, OFF_PEAK);
    expect(info).toMatchObject({ position: 2, highLoad: false });
    expect(info?.estimatedStartAt.getTime()).toBe(OFF_PEAK.getTime());
    expect(await getQueueInfo(db, { ...first, status: "running" }, OFF_PEAK)).toBeNull();
  });
});
