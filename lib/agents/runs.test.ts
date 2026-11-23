import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentEventBatches, agentEvents, agentRequests, agentRuns, appSlugs, users } from "@/lib/db/schema";
import { getAllowance } from "./ledger";
import { authorizeRequest, poolIsBusy, recordRequest } from "./metering";
import type { AgentEvent } from "./events";
import { cancelRun, createRun, deleteRun, finishPendingRunDeletions, getQueueInfo, getRun, ingestEvents, listRuns, readEvents } from "./runs";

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
    expect(run).toMatchObject({ status: "queued", prompt: "a study timer", title: null, peak: false, scheduledFor: null });
    expect(run.estimateLowPct).toBeCloseTo(0.0675);
    expect(run.estimateHighPct).toBeCloseTo(0.135);
  });

  it("marks peak runs and waits for off-peak when asked", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", offPeak: true }, PEAK);
    expect(run.peak).toBe(true);
    expect(run.scheduledFor?.toISOString()).toBe("2026-11-17T10:00:00.000Z");
  });

  it("keeps the off-peak choice on the run, so a retry can keep it (#41)", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", offPeak: true }, PEAK);
    expect(run.options).toMatchObject({ offPeak: true });
    const plain = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, PEAK);
    expect(plain.options).toBeNull();
  });

  it("refuses a member who has asked to delete their account (#16)", async () => {
    const user = await makeUser(db);
    await db.update(users).set({ deletionRequestedAt: OFF_PEAK }).where(eq(users.id, user.id));
    await expect(createRun(db, user.id, { agent: "ship_it", prompt: "a timer" }, OFF_PEAK)).rejects.toMatchObject({ code: "forbidden" });
  });

  describe("a change to a finished app (#5, #12)", () => {
    async function finished(userId: string, slug = "study-timer") {
      const run = await createRun(db, userId, { agent: "ship_it", prompt: "a study timer", appSlug: slug }, OFF_PEAK);
      await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, run.id));
      return run;
    }

    it("binds the change to the app's address when it is queued", async () => {
      const user = await makeUser(db);
      const parent = await finished(user.id);
      const edit = await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: parent.id }, OFF_PEAK);
      expect(edit.appSlug).toBe("study-timer");
    });

    it("lets only one change to an app wait or run at a time, however many are submitted at once", async () => {
      const user = await makeUser(db);
      const parent = await finished(user.id);
      const results = await Promise.all(
        [1, 2, 3].map((n) => createRun(db, user.id, { agent: "ship_it", prompt: `change number ${n}`, parentRunId: parent.id }, OFF_PEAK).then(() => "ok", (err: { code?: string }) => err.code)),
      );
      expect(results.filter((r) => r === "ok")).toHaveLength(1);
      expect(results.filter((r) => r === "too_many_active")).toHaveLength(2);
    });

    it("refuses a parent that is not finished, not the member's, not a build, or has no address of theirs", async () => {
      const [user, other] = [await makeUser(db), await makeUser(db)];
      const queued = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, OFF_PEAK);
      await expect(createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: queued.id }, OFF_PEAK)).rejects.toMatchObject({ code: "invalid" });
      const parent = await finished(user.id, "my-timer");
      await expect(createRun(db, other.id, { agent: "ship_it", prompt: "make it red", parentRunId: parent.id }, OFF_PEAK)).rejects.toMatchObject({ code: "invalid" });
      await db.update(appSlugs).set({ userId: other.id }).where(eq(appSlugs.slug, "my-timer"));
      await expect(createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: parent.id }, OFF_PEAK)).rejects.toMatchObject({ code: "forbidden" });
    });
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

  it("lets at most two of five simultaneous submissions through, and members do not wait on each other", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const attempt = (userId: string, n: number) => createRun(db, userId, { agent: "ship_it", prompt: `build number ${n}` }, OFF_PEAK).then(
      () => "ok",
      (err: { code?: string }) => err.code,
    );
    const results = await Promise.all([...[1, 2, 3, 4, 5].map((n) => attempt(a.id, n)), attempt(b.id, 1)]);
    expect(results.slice(0, 5).filter((r) => r === "ok")).toHaveLength(2);
    expect(results.slice(0, 5).filter((r) => r === "too_many_active")).toHaveLength(3);
    expect(results[5]).toBe("ok");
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

describe("deleteRun", () => {
  async function finishedApp(userId: string, appSlug: string, status: "done" | "failed" = "done") {
    const run = await createRun(db, userId, { agent: "ship_it", prompt: "a study timer", appSlug }, OFF_PEAK);
    await db.update(agentRuns).set({ status, startedAt: OFF_PEAK, finishedAt: OFF_PEAK }).where(eq(agentRuns.id, run.id));
    await db.insert(agentEvents).values({ runId: run.id, seq: 1, kind: "status", payload: { verb: "Planning" } });
    return run;
  }

  it("deletes a finished app whole: its changes, its events, its live files, and frees the address while usage stays counted", async () => {
    const user = await makeUser(db);
    const build = await finishedApp(user.id, "study-timer");
    const [change] = await db.insert(agentRuns).values({ userId: user.id, agent: "ship_it", prompt: "make it red", parentRunId: build.id, appSlug: "study-timer", status: "done" }).returning();
    await recordRequest(db, { runId: build.id, role: "build", model: "m", usagePct: 0.5, tokens }, OFF_PEAK);
    const deleted: string[] = [];
    await deleteRun(db, user.id, build.id, async (slug) => void deleted.push(slug), OFF_PEAK);

    expect(deleted).toEqual(["study-timer"]);
    expect(await getRun(db, user.id, build.id)).toBeNull();
    expect(await getRun(db, user.id, change.id)).toBeNull();
    expect(await db.select().from(agentEvents)).toHaveLength(0);
    expect(await db.select().from(agentRequests)).toHaveLength(1);
    const [slug] = await db.select().from(appSlugs).where(eq(appSlugs.slug, "study-timer"));
    expect(slug).toMatchObject({ userId: null, runId: null, releasedAt: OFF_PEAK });
  });

  it("deletes a failed run alone and keeps the app another run of the member still uses", async () => {
    const user = await makeUser(db);
    const live = await finishedApp(user.id, "study-timer");
    const [failed] = await db.insert(agentRuns).values({ userId: user.id, agent: "ship_it", prompt: "make it blue", parentRunId: live.id, appSlug: "study-timer", status: "failed" }).returning();
    const deleted: string[] = [];
    await deleteRun(db, user.id, failed.id, async (slug) => void deleted.push(slug), OFF_PEAK);
    expect(deleted).toEqual([]);
    expect(await getRun(db, user.id, failed.id)).toBeNull();
    expect(await getRun(db, user.id, live.id)).not.toBeNull();
    const [slug] = await db.select().from(appSlugs).where(eq(appSlugs.slug, "study-timer"));
    expect(slug.releasedAt).toBeNull();
  });

  it("removes the app and frees the address of a failed first build that nothing else uses", async () => {
    const user = await makeUser(db);
    const failed = await finishedApp(user.id, "never-live", "failed");
    const deleted: string[] = [];
    await deleteRun(db, user.id, failed.id, async (slug) => void deleted.push(slug), OFF_PEAK);
    expect(deleted).toEqual(["never-live"]);
    const [slug] = await db.select().from(appSlugs).where(eq(appSlugs.slug, "never-live"));
    expect(slug.releasedAt).toEqual(OFF_PEAK);
  });

  it("refuses a build that is still going and one of another member", async () => {
    const [owner, other] = [await makeUser(db), await makeUser(db)];
    const running = await startRun(owner.id);
    await expect(deleteRun(db, owner.id, running.id, async () => undefined)).rejects.toMatchObject({ code: "invalid" });
    const done = await finishedApp(owner.id, "kept-app");
    await expect(deleteRun(db, other.id, done.id, async () => undefined)).rejects.toMatchObject({ code: "not_found" });
    expect(await getRun(db, owner.id, done.id)).not.toBeNull();
  });

  it("reserves the deletion before wiping: when the Worker fails the build is hidden and cannot be changed, and the retry finishes it (#3)", async () => {
    const owner = await makeUser(db);
    const done = await finishedApp(owner.id, "kept-app");
    await expect(
      deleteRun(db, owner.id, done.id, async () => {
        throw new Error("Worker down");
      }),
    ).rejects.toThrow("Worker down");
    expect(await getRun(db, owner.id, done.id)).toBeNull();
    expect(await listRuns(db, owner.id)).toHaveLength(0);
    expect(await db.select().from(agentEvents)).toHaveLength(1);
    await expect(createRun(db, owner.id, { agent: "ship_it", prompt: "make it red", parentRunId: done.id }, OFF_PEAK)).rejects.toMatchObject({ code: "invalid" });
    const [slug] = await db.select().from(appSlugs).where(eq(appSlugs.slug, "kept-app"));
    expect(slug.releasedAt).toBeNull();

    const wiped: string[] = [];
    expect(await finishPendingRunDeletions(db, async (s) => void wiped.push(s), OFF_PEAK)).toEqual({ finished: 1, failed: 0 });
    expect(wiped).toEqual(["kept-app"]);
    expect(await db.select().from(agentRuns)).toHaveLength(0);
    expect(await db.select().from(agentEvents)).toHaveLength(0);
    const [released] = await db.select().from(appSlugs).where(eq(appSlugs.slug, "kept-app"));
    expect(released).toMatchObject({ userId: null, releasedAt: OFF_PEAK });
  });

  it("does not wipe an app while a queued change to it exists (#12)", async () => {
    const owner = await makeUser(db);
    const done = await finishedApp(owner.id, "kept-app");
    const edit = await createRun(db, owner.id, { agent: "ship_it", prompt: "make it red", parentRunId: done.id }, OFF_PEAK);
    expect(edit.appSlug).toBe("kept-app");
    const deleted: string[] = [];
    await expect(deleteRun(db, owner.id, done.id, async (s) => void deleted.push(s))).rejects.toMatchObject({ code: "invalid" });
    expect(deleted).toEqual([]);
    expect(await getRun(db, owner.id, done.id)).not.toBeNull();
  });

  it("never wipes an app whose address the registry gives to another member, and derives a Launch Kit artifact from its run id (#4)", async () => {
    const [owner, other] = [await makeUser(db), await makeUser(db)];
    const mine = await finishedApp(owner.id, "shared-name");
    await db.update(appSlugs).set({ userId: other.id, runId: null }).where(eq(appSlugs.slug, "shared-name"));
    const deleted: string[] = [];
    await deleteRun(db, owner.id, mine.id, async (s) => void deleted.push(s), OFF_PEAK);
    expect(deleted).toEqual([]);
    expect(await db.select().from(appSlugs)).toMatchObject([{ slug: "shared-name", userId: other.id, releasedAt: null }]);

    const [kit] = await db.insert(agentRuns).values({ userId: owner.id, agent: "launch_kit", prompt: "kit", status: "done", appSlug: "someone-elses" }).returning();
    await deleteRun(db, owner.id, kit.id, async (s) => void deleted.push(s), OFF_PEAK);
    expect(deleted).toEqual([`lk-${kit.id.replaceAll("-", "")}`]);
  });

  it("refuses a run that still holds a place in a sandbox", async () => {
    const user = await makeUser(db);
    const done = await finishedApp(user.id, "held-app");
    await db.update(agentRuns).set({ sandboxRowId: crypto.randomUUID(), tenantSlot: 0 }).where(eq(agentRuns.id, done.id));
    await expect(deleteRun(db, user.id, done.id, async () => undefined)).rejects.toMatchObject({ code: "invalid" });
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

  it("records a call without an allowance as unreported and debits the member nothing", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    const result = await recordRequest(db, { runId: run.id, role: "build", model: "m", usagePct: null, tokens, status: 200 }, OFF_PEAK);
    expect(result).toMatchObject({ unreported: true, usagePct: 0 });
    await recordRequest(db, { runId: run.id, role: "build", model: "m", usagePct: null, tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, status: 502 }, OFF_PEAK);
    const rows = await db.select().from(agentRequests);
    expect(rows.map((r) => [r.unreported, r.usagePct, r.status])).toEqual([
      [true, 0, 200],
      [true, 0, 502],
    ]);
    const [updated] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(updated.usagePct).toBe(0);
    expect(updated.tokensCacheRead).toBe(400);
    expect((await getAllowance(db, user.id, OFF_PEAK)).usedPct).toBe(0);
    expect(await poolIsBusy(db, OFF_PEAK)).toBe(false);
  });

  it("stores a report that is sent again once, however it arrives", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    const call = { runId: run.id, callId: "call-0001-aaaa", role: "build" as const, model: "m", usagePct: 0.02, tokens };
    expect(await recordRequest(db, call, OFF_PEAK)).toMatchObject({ duplicate: false });
    expect(await recordRequest(db, call, OFF_PEAK)).toMatchObject({ duplicate: true });
    await Promise.all([recordRequest(db, call, OFF_PEAK), recordRequest(db, call, OFF_PEAK)]);
    await recordRequest(db, { ...call, callId: "call-0002-bbbb", usagePct: 0.01 }, OFF_PEAK);
    expect(await db.select().from(agentRequests)).toHaveLength(2);
    const [updated] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(updated.usagePct).toBeCloseTo(0.03);
    expect(updated.tokensIn).toBe(200);
    expect((await getAllowance(db, user.id, OFF_PEAK)).usedPct).toBeCloseTo(0.03);
    const [member] = await db.select({ t: users.lifetimeTokens }).from(users).where(eq(users.id, user.id));
    expect(member.t).toBe(2 * 560);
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

  it("refuses further calls once the owner is no longer active, even on a live run", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    expect(await authorizeRequest(db, run.id, "build", OFF_PEAK)).toMatchObject({ allowed: true });
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, user.id));
    expect(await authorizeRequest(db, run.id, "build", OFF_PEAK)).toMatchObject({ allowed: false, reason: "ineligible" });
    await db.update(users).set({ status: "banned" }).where(eq(users.id, user.id));
    expect(await authorizeRequest(db, run.id, "build", OFF_PEAK)).toMatchObject({ allowed: false, reason: "ineligible" });
  });

  it("refuses further calls once the owner has asked to delete their account", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, user.id));
    expect(await authorizeRequest(db, run.id, "build", OFF_PEAK)).toMatchObject({ allowed: false, reason: "ineligible" });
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

  it("stores a batch that is sent again once: events, sequence numbers, text and step count", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    const batch: AgentEvent[] = [
      { kind: "message", id: "m1", text: "Hello", done: false },
      { kind: "tool", callId: "a", tool: "bash", label: "Install", state: "done" },
    ];
    expect(await ingestEvents(db, run.id, batch, new Date(), "batch-0001-aaaa")).toEqual({ accepted: 2, finished: false });
    expect(await ingestEvents(db, run.id, batch, new Date(), "batch-0001-aaaa")).toEqual({ accepted: 0, finished: false, duplicate: true });
    await Promise.all([ingestEvents(db, run.id, batch, new Date(), "batch-0001-aaaa"), ingestEvents(db, run.id, batch, new Date(), "batch-0001-aaaa")]);
    expect((await readEvents(db, run.id)).map((e) => e.seq)).toEqual([1, 2]);
    expect((await getRun(db, user.id, run.id))?.stepCount).toBe(1);
    await ingestEvents(db, run.id, batch, new Date(), "batch-0002-bbbb");
    expect((await readEvents(db, run.id)).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect((await getRun(db, user.id, run.id))?.stepCount).toBe(2);
    await ingestEvents(db, run.id, batch);
    await ingestEvents(db, run.id, batch);
    expect((await readEvents(db, run.id)).map((e) => e.seq)).toHaveLength(8);
  });

  it("tells a sender repeating its own batch from another sender sending the same batch (#25)", async () => {
    const user = await makeUser(db);
    const run = await startRun(user.id);
    const batch: AgentEvent[] = [{ kind: "status", verb: "Drafting" }];
    expect(await ingestEvents(db, run.id, batch, new Date(), "portfolio-start", "attempt-aaaa")).toEqual({ accepted: 1, finished: false });
    expect(await ingestEvents(db, run.id, batch, new Date(), "portfolio-start", "attempt-aaaa")).toEqual({ accepted: 0, finished: false });
    expect(await ingestEvents(db, run.id, batch, new Date(), "portfolio-start", "attempt-bbbb")).toEqual({ accepted: 0, finished: false, duplicate: true });
    expect(await ingestEvents(db, run.id, batch, new Date(), "portfolio-start")).toEqual({ accepted: 0, finished: false, duplicate: true });
    expect((await readEvents(db, run.id)).map((e) => e.seq)).toEqual([1]);
  });

  describe("per-run bounds", () => {
    const failedWith = { status: "failed", error: "The build went past its limits and was stopped." };

    it("stops a run that passes its step cap, but lets the batch that finishes it through", async () => {
      const user = await makeUser(db);
      const run = await startRun(user.id);
      await db.update(agentRuns).set({ stepCount: 120 }).where(eq(agentRuns.id, run.id));
      await ingestEvents(db, run.id, [{ kind: "done", liveUrl: "https://study.example.com/" }]);
      expect((await getRun(db, user.id, run.id))?.status).toBe("done");
      const other = await startRun(user.id);
      await db.update(agentRuns).set({ stepCount: 120 }).where(eq(agentRuns.id, other.id));
      expect(await ingestEvents(db, other.id, [{ kind: "status", verb: "More work" }])).toEqual({ accepted: 1, finished: true });
      expect(await getRun(db, user.id, other.id)).toMatchObject(failedWith);
      expect((await readEvents(db, other.id)).map((e) => e.event.kind)).toEqual(["error"]);
    });

    it("stops a run that stores too many events or too many bytes", async () => {
      const user = await makeUser(db);
      const many = await startRun(user.id);
      await db.insert(agentEvents).values(Array.from({ length: 5000 }, (_, i) => ({ runId: many.id, seq: i + 1, kind: "status", payload: { verb: "x" } })));
      await ingestEvents(db, many.id, [{ kind: "status", verb: "one more" }]);
      expect(await getRun(db, user.id, many.id)).toMatchObject(failedWith);

      const big = await startRun(user.id);
      const payload = { text: "x".repeat(11 * 1024 * 1024) };
      await db.insert(agentEvents).values([1, 2].map((seq) => ({ runId: big.id, seq, kind: "log", payload })));
      await ingestEvents(db, big.id, [{ kind: "status", verb: "one more" }]);
      expect(await getRun(db, user.id, big.id)).toMatchObject(failedWith);
    });

    it("forgets a finished run's batch ids", async () => {
      const user = await makeUser(db);
      const run = await startRun(user.id);
      await ingestEvents(db, run.id, [{ kind: "status", verb: "a" }], new Date(), "batch-0001-aaaa");
      await ingestEvents(db, run.id, [{ kind: "done" }], new Date(), "batch-0002-bbbb");
      expect(await db.select().from(agentEventBatches).where(eq(agentEventBatches.runId, run.id))).toHaveLength(0);
    });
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

  it("counts only work that can run ahead: due sandbox builds, and places actually held in a sandbox (#40)", async () => {
    const [a, b, c, d] = [await makeUser(db), await makeUser(db), await makeUser(db), await makeUser(db)];
    const waiting = await createRun(db, a.id, { agent: "ship_it", prompt: "waits for off-peak", offPeak: true }, PEAK);
    const portfolio = await db.insert(agentRuns).values({ userId: b.id, agent: "portfolio", prompt: "draft", queuedAt: new Date(OFF_PEAK.getTime() + 500) }).returning();
    const asleep = await db.insert(agentRuns).values({ userId: c.id, agent: "ship_it", prompt: "asleep", scheduledFor: new Date(OFF_PEAK.getTime() + 3600_000), queuedAt: new Date(OFF_PEAK.getTime() + 600) }).returning();
    const mine = await createRun(db, d.id, { agent: "ship_it", prompt: "mine" }, new Date(OFF_PEAK.getTime() + 1000));
    await db.update(agentRuns).set({ scheduledFor: new Date(OFF_PEAK.getTime() + 3600_000) }).where(eq(agentRuns.id, waiting.id));
    expect(portfolio).toHaveLength(1);
    expect(asleep).toHaveLength(1);
    expect((await getQueueInfo(db, mine, OFF_PEAK))?.position).toBe(1);

    const [running] = await db.insert(agentRuns).values({ userId: a.id, agent: "ship_it", prompt: "running", status: "running" }).returning();
    expect(running.sandboxRowId).toBeNull();
    for (let i = 0; i < 20; i += 1) await db.insert(agentRuns).values({ userId: a.id, agent: "portfolio", prompt: "draft", status: "running" });
    expect((await getQueueInfo(db, mine, OFF_PEAK))?.highLoad).toBe(false);
  });
});
