import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentEvents, agentRequests, agentRuns, agentSandboxes } from "@/lib/db/schema";
import { FAKE_ACCOUNT } from "@/lib/github/fake";
import { saveConnection } from "./launch-kit";
import { isRole } from "./models";
import { recordRequest } from "./metering";
import { createRun, ingestEvents } from "./runs";
import { dispatchQueuedRuns, maintainAgentRuns, settleRun, type SchedulerDeps } from "./scheduler";
import { FakeSandboxProvider } from "./sandbox/fake";

const NOW = new Date("2026-11-18T15:00:00Z");
let db: Db;
let provider: FakeSandboxProvider;
let deps: SchedulerDeps;

function makeProvider(maxSandboxes?: number) {
  const p: FakeSandboxProvider = new FakeSandboxProvider({
    speed: 0,
    maxSandboxes,
    onEvents: async (runId, events) => {
      const result = await ingestEvents(db, runId, events, NOW);
      if (result.finished) await settleRun(db, runId, deps);
    },
    onUsage: async (runId, usage) => {
      if (isRole(usage.role)) await recordRequest(db, { runId, role: usage.role, model: usage.model, usagePct: usage.usagePct, tokens: usage.tokens }, NOW);
    },
  });
  return p;
}

async function until<T>(read: () => Promise<T | null | false>, timeoutMs = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for the run.");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const statusOf = async (id: string) => (await db.select().from(agentRuns).where(eq(agentRuns.id, id)))[0];

beforeEach(async () => {
  db = await createTestDb();
  provider = makeProvider();
  deps = { provider, now: () => NOW, mintRunToken: async () => "token" };
});

afterEach(() => {
  provider = undefined as never;
});

describe("dispatchQueuedRuns", () => {
  it("starts a queued run in a fresh sandbox, replays it to the end and releases the place", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer that roasts you" }, NOW);
    expect(await dispatchQueuedRuns(db, deps)).toEqual({ started: 1 });
    const done = await until(async () => {
      const r = await statusOf(run.id);
      return r.status === "done" && r.sandboxRowId === null ? r : null;
    });
    expect(done.usagePct).toBeGreaterThan(0.09);
    expect(done.stepCount).toBeGreaterThan(5);
    expect(done.liveUrl).toContain(run.id);
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ status: "closed", tenants: 0 });
    expect((await db.select().from(agentRequests)).length).toBe(7);
    expect((await db.select().from(agentEvents).where(eq(agentEvents.runId, run.id))).length).toBeGreaterThan(40);
  });

  it("does not start a run whose off-peak time has not come, or one that is not a sandbox agent", async () => {
    const user = await makeUser(db);
    const peak = new Date("2026-11-17T07:00:00Z");
    const later = await createRun(db, user.id, { agent: "ship_it", prompt: "a timer", offPeak: true }, peak);
    const text = await createRun(db, user.id, { agent: "portfolio", prompt: "my resume" }, NOW);
    deps = { ...deps, now: () => peak };
    expect(await dispatchQueuedRuns(db, deps)).toEqual({ started: 0 });
    expect((await statusOf(later.id)).status).toBe("queued");
    expect((await statusOf(text.id)).status).toBe("queued");
  });

  it("holds every run while the pool is over its five hour limit", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const busy = await createRun(db, a.id, { agent: "ship_it", prompt: "busy" }, NOW);
    await db.update(agentRuns).set({ status: "running" }).where(eq(agentRuns.id, busy.id));
    await recordRequest(db, { runId: busy.id, role: "build", model: "m", usagePct: 17, tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 } }, NOW);
    await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, busy.id));
    const waiting = await createRun(db, b.id, { agent: "ship_it", prompt: "wait" }, NOW);
    expect(await dispatchQueuedRuns(db, deps)).toEqual({ started: 0 });
    expect((await statusOf(waiting.id)).status).toBe("queued");
  });

  it("starts runs oldest first", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const first = await createRun(db, a.id, { agent: "ship_it", prompt: "first" }, NOW);
    const second = await createRun(db, b.id, { agent: "ship_it", prompt: "second" }, new Date(NOW.getTime() + 1000));
    provider = makeProvider();
    deps = { ...deps, provider };
    await dispatchQueuedRuns(db, deps);
    await until(async () => (await statusOf(first.id)).status === "done" && (await statusOf(second.id)).status === "done");
    expect((await statusOf(first.id)).startedAt!.getTime()).toBeLessThanOrEqual((await statusOf(second.id)).startedAt!.getTime());
  });
});

describe("a Launch Kit run whose repository changed while it waited", () => {
  it("ends with the reason, not a retry, and never reaches the sandbox", async () => {
    vi.stubEnv("APPS_WORKER_URL", "https://apps-worker.example.workers.dev");
    const user = await makeUser(db);
    await saveConnection(db, user.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const run = await createRun(
      db,
      user.id,
      {
        agent: "launch_kit",
        prompt: "Launch Kit for dev-account/journal-notes",
        options: { launchKit: { repo: `${FAKE_ACCOUNT}/journal-notes`, branch: "main", installationId: 1, outputs: { readme: true, gif: false, cover: false, posts: false } } },
      },
      NOW,
    );
    const exec = vi.fn();
    const live = Object.assign(Object.create(provider), { name: "e2b", exec, previewUrl: async () => null });
    expect(await dispatchQueuedRuns(db, { ...deps, provider: live, proxyUrl: "https://llm.example.workers.dev" })).toEqual({ started: 1 });
    const events = await db.select().from(agentEvents).where(eq(agentEvents.runId, run.id));
    const error = events.find((e) => e.kind === "error")?.payload as { message?: string; retryable?: boolean } | undefined;
    expect(error?.message).toContain("repository changed while the run waited");
    expect(error?.message).toContain("private");
    expect(error?.retryable).toBe(false);
    expect((await statusOf(run.id)).status).toBe("failed");
    expect(exec).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining("pn-runner"), expect.anything());
  });
});

describe("overflow sharing", () => {
  async function occupiedSandbox() {
    const created = await provider.create({ timeoutMs: 60 * 60 * 1000 });
    const [row] = await db
      .insert(agentSandboxes)
      .values({ provider: "fake", providerId: created.id, expiresAt: new Date(NOW.getTime() + 55 * 60 * 1000), tenants: 1 })
      .returning();
    const owner = await makeUser(db);
    const [holder] = await db
      .insert(agentRuns)
      .values({ userId: owner.id, agent: "ship_it", prompt: "holder", status: "running", sandboxRowId: row.id, tenantSlot: 0, startedAt: NOW })
      .returning();
    return { row, holder };
  }

  it("joins a sandbox with a free place when the vendor has no room, and leaves it open when the tenant ends", async () => {
    provider = makeProvider(1);
    deps = { ...deps, provider };
    const { row } = await occupiedSandbox();
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "second tenant" }, NOW);
    expect(await dispatchQueuedRuns(db, deps)).toEqual({ started: 1 });
    const started = await statusOf(run.id);
    expect(started).toMatchObject({ sandboxRowId: row.id, tenantSlot: 1 });
    await until(async () => {
      const r = await statusOf(run.id);
      return r.status === "done" && r.sandboxRowId === null;
    });
    expect((await db.select().from(agentSandboxes).where(eq(agentSandboxes.id, row.id)))[0]).toMatchObject({ status: "active", tenants: 1 });
  });

  it("queues when both places are taken, and does not join a sandbox with under 25 minutes left", async () => {
    provider = makeProvider(1);
    deps = { ...deps, provider };
    const { row } = await occupiedSandbox();
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "must wait" }, NOW);
    await db.update(agentSandboxes).set({ expiresAt: new Date(NOW.getTime() + 20 * 60 * 1000) }).where(eq(agentSandboxes.id, row.id));
    expect(await dispatchQueuedRuns(db, deps)).toEqual({ started: 0 });
    expect((await statusOf(run.id)).status).toBe("queued");
  });
});

describe("settleRun and maintenance", () => {
  it("is idempotent and releases a cancelled run", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a timer" }, NOW);
    provider = makeProvider();
    deps = { ...deps, provider };
    const claimed = await provider.create({ timeoutMs: 60 * 60 * 1000 });
    const [row] = await db.insert(agentSandboxes).values({ provider: "fake", providerId: claimed.id, expiresAt: claimed.expiresAt, tenants: 1 }).returning();
    await db.update(agentRuns).set({ status: "cancelled", sandboxRowId: row.id, tenantSlot: 0 }).where(eq(agentRuns.id, run.id));
    await settleRun(db, run.id, deps);
    await settleRun(db, run.id, deps);
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ status: "closed", tenants: 0 });
    expect((await statusOf(run.id)).sandboxRowId).toBeNull();
  });

  it("fails a run that overran its time and starts the next queued run", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const stuck = await createRun(db, a.id, { agent: "ship_it", prompt: "stuck" }, NOW);
    await db
      .update(agentRuns)
      .set({ status: "running", startedAt: new Date(NOW.getTime() - 40 * 60 * 1000) })
      .where(eq(agentRuns.id, stuck.id));
    const next = await createRun(db, b.id, { agent: "ship_it", prompt: "next" }, NOW);
    const result = await maintainAgentRuns(db, deps);
    expect(result).toMatchObject({ failed: 1, started: 1 });
    expect(await statusOf(stuck.id)).toMatchObject({ status: "failed", error: "The build took longer than allowed. Try again." });
    await until(async () => (await statusOf(next.id)).status === "done");
  });
});
