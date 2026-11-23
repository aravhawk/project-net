import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentEvents, agentRequests, agentRuns, agentSandboxes, users } from "@/lib/db/schema";
import { FAKE_ACCOUNT } from "@/lib/github/fake";
import { saveConnection } from "./launch-kit";
import { isRole } from "./models";
import { recordRequest } from "./metering";
import { createRun, ingestEvents } from "./runs";
import { runDeadlineMinutes } from "./runner-launch";
import { dispatchQueuedRuns, lockJoinable, maintainAgentRuns, settleRun, type SchedulerDeps } from "./scheduler";
import { FakeSandboxProvider } from "./sandbox/fake";
import { describeTenant } from "./sandbox/tenancy";
import type { ExecOptions, ExecResult, SandboxProvider } from "./sandbox/types";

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
  vi.stubEnv("APPS_WORKER_URL", "https://apps-worker.example.workers.dev");
  vi.stubEnv("APPS_DOMAIN", "pnapps.example");
  vi.stubEnv("LLM_PROXY_URL", "https://llm-proxy.example.workers.dev");
  db = await createTestDb();
  provider = makeProvider();
  deps = { provider, now: () => NOW, mintRunToken: async () => "token", isPublished: async () => false };
});

afterEach(() => {
  vi.unstubAllEnvs();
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
        options: { launchKit: { repo: `${FAKE_ACCOUNT}/journal-notes`, repoId: 3, branch: "main", installationId: 1, outputs: { readme: true, gif: false, cover: false, posts: false } } },
      },
      NOW,
    );
    const exec = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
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
      .values({ provider: "fake", providerId: created.id, expiresAt: new Date(NOW.getTime() + 55 * 60 * 1000), tenants: 1, limitsVerified: true })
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

describe("sharing a sandbox safely", () => {
  const isVerify = (command: string) => command.includes("is not in effect");
  const isStrictAdd = (command: string) => command.includes("a tenant limit could not be set");

  async function twoRuns() {
    const a = await makeUser(db);
    const b = await makeUser(db);
    const first = await createRun(db, a.id, { agent: "ship_it", prompt: "first" }, NOW);
    const second = await createRun(db, b.id, { agent: "ship_it", prompt: "second" }, new Date(NOW.getTime() + 1000));
    return { first, second };
  }

  it("does not put a second tenant in a sandbox whose first tenant's limits were not verified (#6)", async () => {
    const { first, second } = await twoRuns();
    const world = scriptedProvider({ capacity: true, exec: ({ command }) => ({ exitCode: isVerify(command) ? 1 : 0, stdout: "", stderr: "" }) });
    expect(await dispatchQueuedRuns(db, { ...deps, provider: world.provider })).toEqual({ started: 1 });
    expect((await statusOf(first.id)).status).toBe("running");
    expect((await statusOf(second.id)).status).toBe("queued");
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ limitsVerified: false });
  });

  it("joins a sandbox whose limits were verified, with a strict tenant setup and its own verification (#6)", async () => {
    const { second } = await twoRuns();
    const world = scriptedProvider({ capacity: true });
    expect(await dispatchQueuedRuns(db, { ...deps, provider: world.provider })).toEqual({ started: 2 });
    expect((await statusOf(second.id))).toMatchObject({ status: "running", tenantSlot: 1 });
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ limitsVerified: true, tenants: 2 });
    expect(world.execs.filter((e) => isStrictAdd(e.command))).toHaveLength(1);
    expect(world.execs.filter((e) => isVerify(e.command))).toHaveLength(2);
  });

  it("removes a joining tenant whose limits are not in effect and puts its run back in the queue with its place (#6)", async () => {
    const { first, second } = await twoRuns();
    let verifies = 0;
    const world = scriptedProvider({ capacity: true, exec: ({ command }) => ({ exitCode: isVerify(command) && ++verifies === 2 ? 1 : 0, stdout: "", stderr: "" }) });
    expect(await dispatchQueuedRuns(db, { ...deps, provider: world.provider })).toEqual({ started: 2 });
    expect(await statusOf(first.id)).toMatchObject({ status: "running" });
    expect(await statusOf(second.id)).toMatchObject({ status: "queued", sandboxRowId: null, tenantSlot: null, startedAt: null });
    expect(world.execs.some((e) => e.command.includes("userdel") && e.command.includes(describeTenant(second.id, 1).worker))).toBe(true);
    expect(world.execs.filter((e) => e.options.background)).toHaveLength(1);
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ limitsVerified: false, tenants: 1 });
  });

  it("sets up a joining tenant that could not be limited as a queued run, not as a failed one (#6)", async () => {
    const { second } = await twoRuns();
    const world = scriptedProvider({ capacity: true, exec: ({ command }) => ({ exitCode: isStrictAdd(command) ? 42 : 0, stdout: "", stderr: "limit" }) });
    await dispatchQueuedRuns(db, { ...deps, provider: world.provider });
    expect((await statusOf(second.id)).status).toBe("queued");
  });

  it("will not place a run in a sandbox that closed after the placement read it (#13)", async () => {
    const created = await provider.create({ timeoutMs: 60 * 60 * 1000 });
    const [row] = await db.insert(agentSandboxes).values({ provider: "fake", providerId: created.id, expiresAt: new Date(NOW.getTime() + 55 * 60 * 1000), tenants: 0, limitsVerified: true }).returning();
    expect(await db.transaction((tx) => lockJoinable(tx, row.id, NOW))).toMatchObject({ slot: 0 });
    await db.update(agentSandboxes).set({ status: "closing" }).where(eq(agentSandboxes.id, row.id));
    expect(await db.transaction((tx) => lockJoinable(tx, row.id, NOW))).toBeNull();
    await db.update(agentSandboxes).set({ status: "active", expiresAt: new Date(NOW.getTime() + 10 * 60 * 1000) }).where(eq(agentSandboxes.id, row.id));
    expect(await db.transaction((tx) => lockJoinable(tx, row.id, NOW))).toBeNull();
    await db.update(agentSandboxes).set({ expiresAt: new Date(NOW.getTime() + 55 * 60 * 1000), limitsVerified: false }).where(eq(agentSandboxes.id, row.id));
    expect(await db.transaction((tx) => lockJoinable(tx, row.id, NOW))).toBeNull();
  });

  it("falls back to a new or another sandbox when the one it chose is gone, instead of joining it (#13)", async () => {
    const { second } = await twoRuns();
    const world = scriptedProvider({ capacity: true });
    await dispatchQueuedRuns(db, { ...deps, provider: world.provider });
    // the sandbox of the first run closes; the second run, placed later, must not land in it
    await db.update(agentSandboxes).set({ status: "closing" });
    const third = await createRun(db, (await makeUser(db)).id, { agent: "ship_it", prompt: "third" }, new Date(NOW.getTime() + 2000));
    await dispatchQueuedRuns(db, { ...deps, provider: world.provider });
    expect((await statusOf(third.id)).sandboxRowId).not.toBe((await statusOf(second.id)).sandboxRowId);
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

type ExecCall = { id: string; command: string; options: ExecOptions };

/** A provider that is not the fake one, so the scheduler runs the real tenant setup and teardown paths against scripted answers. */
function scriptedProvider(script: { exec?: (call: ExecCall, n: number) => ExecResult | Promise<ExecResult>; destroy?: (id: string, n: number) => Promise<void>; capacity?: boolean } = {}) {
  const execs: ExecCall[] = [];
  const written: { path: string; data: string }[] = [];
  const destroyed: string[] = [];
  let sandboxes = 0;
  const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "" };
  const provider = {
    name: "e2b",
    create: async () => {
      if (script.capacity && sandboxes > 0) throw new Error("capacity");
      sandboxes += 1;
      return { id: `sbx-${sandboxes}`, expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000) };
    },
    exec: async (id: string, command: string, options: ExecOptions = {}) => {
      execs.push({ id, command, options });
      if (options.background) return { pid: 1, wait: async () => ok, kill: async () => true };
      return script.exec ? script.exec({ id, command, options }, execs.length) : ok;
    },
    writeFiles: async (_id: string, files: { path: string; data: string }[]) => {
      written.push(...files);
    },
    previewUrl: async (id: string, port: number) => `https://${port}-${id}.sandbox.example`,
    destroy: async (id: string) => {
      destroyed.push(id);
      await script.destroy?.(id, destroyed.length);
    },
    isCapacityError: () => script.capacity === true,
  } as unknown as SandboxProvider;
  return { provider, execs, written, destroyed };
}

describe("starting a run in a real sandbox", () => {
  it("fails a queued run, and goes on to the next, when the sandbox cannot be created for a reason other than capacity", async () => {
    const a = await makeUser(db);
    const b = await makeUser(db);
    const first = await createRun(db, a.id, { agent: "ship_it", prompt: "first" }, NOW);
    const second = await createRun(db, b.id, { agent: "ship_it", prompt: "second" }, new Date(NOW.getTime() + 1000));
    const world = scriptedProvider();
    let calls = 0;
    const create = world.provider.create.bind(world.provider);
    world.provider.create = async (options) => {
      calls += 1;
      if (calls === 1) throw new Error("400: template not available");
      return create(options);
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await dispatchQueuedRuns(db, { ...deps, provider: world.provider })).toEqual({ started: 1 });
    error.mockRestore();
    expect(await statusOf(first.id)).toMatchObject({ status: "failed", error: "The build could not start. Nothing was charged. Try again." });
    expect((await statusOf(second.id)).status).toBe("running");
  });

  it("does not launch the runner when tenant setup or the file ownership change exits nonzero, and releases the place", async () => {
    for (const failing of ["useradd", "chown"]) {
      const user = await makeUser(db);
      const run = await createRun(db, user.id, { agent: "ship_it", prompt: `failing ${failing}` }, NOW);
      const world = scriptedProvider({ exec: ({ command }) => ({ exitCode: command.includes(failing) ? 1 : 0, stdout: "", stderr: `${failing} failed` }) });
      expect(await dispatchQueuedRuns(db, { ...deps, provider: world.provider })).toEqual({ started: 1 });
      expect(world.execs.some((e) => e.options.background)).toBe(false);
      expect(await statusOf(run.id)).toMatchObject({ status: "failed", sandboxRowId: null, tenantSlot: null, error: "The build could not start. Nothing was charged. Try again." });
      expect(world.destroyed).toHaveLength(1);
    }
  });

  it("never puts the run token on a command line: it goes into a private file the tenant's shell reads", async () => {
    const token = "v1.run.secret-value-0001.123.abcdef";
    const user = await makeUser(db);
    await createRun(db, user.id, { agent: "ship_it", prompt: "a timer" }, NOW);
    const world = scriptedProvider();
    await dispatchQueuedRuns(db, { ...deps, provider: world.provider, mintRunToken: async () => token });
    expect(world.execs.length).toBeGreaterThan(2);
    for (const e of world.execs) expect(JSON.stringify(e)).not.toContain(token);
    expect(world.written.find((f) => f.path.endsWith("/.pn-run-token"))?.data).toBe(token);
    expect(world.written.find((f) => f.path.endsWith("/run.json"))?.data).not.toContain(token);
    expect(world.execs.some((e) => e.command.includes("chmod 0400") && e.command.includes(".pn-run-token"))).toBe(true);
    expect(world.execs.find((e) => e.options.background)?.command).toContain("PN_RUN_TOKEN=\"$(cat");
  });

  it("removes the tenant it just started when the run was cancelled while it was being set up", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a timer" }, NOW);
    let cancel: (() => Promise<void>) | null = null;
    const world = scriptedProvider({
      exec: async ({ command }) => {
        if (command.includes("chmod 0400")) await cancel?.();
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    const d = { ...deps, provider: world.provider };
    cancel = async () => {
      await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, run.id));
      await settleRun(db, run.id, d);
    };
    await dispatchQueuedRuns(db, d);
    const runnerAt = world.execs.findIndex((e) => e.options.background);
    expect(runnerAt).toBeGreaterThan(-1);
    const removalsAfter = world.execs.slice(runnerAt + 1).filter((e) => e.command.includes("userdel"));
    expect(removalsAfter).toHaveLength(1);
    expect(await statusOf(run.id)).toMatchObject({ status: "cancelled", sandboxRowId: null });
  });

  it("gives the background runner an explicit lifetime instead of the provider's one minute default", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a timer" }, NOW);
    const world = scriptedProvider();
    await dispatchQueuedRuns(db, { ...deps, provider: world.provider });
    const runner = world.execs.filter((e) => e.options.background);
    expect(runner).toHaveLength(1);
    expect(runner[0].options.timeoutMs).toBe(runDeadlineMinutes(run) * 60_000);
    expect(runner[0].options.timeoutMs).toBeGreaterThan(60_000);
    expect((await statusOf(run.id)).status).toBe("running");
  });
});

describe("teardown that fails", () => {
  async function finishedSolo(world: ReturnType<typeof scriptedProvider>) {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a timer" }, NOW);
    await dispatchQueuedRuns(db, { ...deps, provider: world.provider });
    await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, run.id));
    return run;
  }

  it("keeps the sandbox on record until the provider has destroyed it, and a later pass finishes the job", async () => {
    const world = scriptedProvider({
      destroy: async (_id, n) => {
        if (n === 1) throw new Error("provider is down");
      },
    });
    const d = { ...deps, provider: world.provider };
    const run = await finishedSolo(world);
    await settleRun(db, run.id, d);
    await settleRun(db, run.id, d);
    expect(await statusOf(run.id)).toMatchObject({ sandboxRowId: null, tenantSlot: null });
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ status: "closing", tenants: 0 });
    expect(world.destroyed).toHaveLength(1);
    await maintainAgentRuns(db, d);
    expect(world.destroyed).toHaveLength(2);
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ status: "closed" });
    await maintainAgentRuns(db, d);
    expect(world.destroyed).toHaveLength(2);
  });

  it("keeps a shared tenant's place taken until its removal succeeds, then frees it for the next run", async () => {
    let failRemoval = true;
    const world = scriptedProvider({
      capacity: true,
      exec: ({ command }) => (command.includes("userdel") && failRemoval ? { exitCode: 1, stdout: "", stderr: "busy" } : { exitCode: 0, stdout: "", stderr: "" }),
    });
    const d = { ...deps, provider: world.provider };
    const [a, b, c] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const first = await createRun(db, a.id, { agent: "ship_it", prompt: "first" }, NOW);
    const second = await createRun(db, b.id, { agent: "ship_it", prompt: "second" }, new Date(NOW.getTime() + 1000));
    await dispatchQueuedRuns(db, d);
    const [box] = await db.select().from(agentSandboxes);
    expect(await statusOf(second.id)).toMatchObject({ status: "running", sandboxRowId: box.id, tenantSlot: 1 });
    const third = await createRun(db, c.id, { agent: "ship_it", prompt: "third" }, new Date(NOW.getTime() + 2000));

    await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, second.id));
    await settleRun(db, second.id, d);
    expect(await statusOf(second.id)).toMatchObject({ sandboxRowId: box.id, tenantSlot: 1 });
    expect(await dispatchQueuedRuns(db, d)).toEqual({ started: 0 });
    expect((await statusOf(third.id)).status).toBe("queued");
    expect(world.destroyed).toHaveLength(0);

    failRemoval = false;
    expect(await maintainAgentRuns(db, d)).toMatchObject({ settled: 1, started: 1 });
    expect(await statusOf(second.id)).toMatchObject({ sandboxRowId: null, tenantSlot: null });
    expect(await statusOf(third.id)).toMatchObject({ status: "running", sandboxRowId: box.id, tenantSlot: 1 });
    expect((await statusOf(first.id)).sandboxRowId).toBe(box.id);
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ status: "active", tenants: 2 });
  });
});

describe("settlement that overlaps placement", () => {
  it("removes the tenant even when its sandbox looked empty, because another run can join before the release", async () => {
    let dispatchB: (() => Promise<unknown>) | null = null;
    const world = scriptedProvider({
      capacity: true,
      exec: async ({ command }) => {
        if (command.includes("userdel") && dispatchB) await dispatchB();
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    const d = { ...deps, provider: world.provider };
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const first = await createRun(db, a.id, { agent: "ship_it", prompt: "first" }, NOW);
    await dispatchQueuedRuns(db, d);
    await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, first.id));
    const second = await createRun(db, b.id, { agent: "ship_it", prompt: "second" }, new Date(NOW.getTime() + 1000));
    dispatchB = () => dispatchQueuedRuns(db, d);

    await settleRun(db, first.id, d);
    const removals = world.execs.filter((e) => e.command.includes("userdel"));
    expect(removals).toHaveLength(1);
    expect(removals[0].command).toContain(describeTenant(first.id, 0).user);
    expect(await statusOf(first.id)).toMatchObject({ sandboxRowId: null, tenantSlot: null });
    expect(await statusOf(second.id)).toMatchObject({ status: "running", tenantSlot: 1 });
    expect(world.destroyed).toHaveLength(0);
    expect((await db.select().from(agentSandboxes))[0]).toMatchObject({ status: "active" });
  });
});

describe("a build whose final report never arrived (#14)", () => {
  async function overranBuild(published: boolean | "error") {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "stuck" }, NOW);
    await db.update(agentRuns).set({ status: "running", startedAt: new Date(NOW.getTime() - 40 * 60 * 1000) }).where(eq(agentRuns.id, run.id));
    const asked: string[][] = [];
    const d: SchedulerDeps = {
      ...deps,
      isPublished: async (slug, version) => {
        asked.push([slug, version]);
        if (published === "error") throw new Error("Worker down");
        return published;
      },
    };
    return { run, asked, d };
  }

  it("is finished, not failed, when the apps server already holds its version", async () => {
    const { run, asked, d } = await overranBuild(true);
    expect(await maintainAgentRuns(db, d)).toMatchObject({ failed: 0 });
    expect(asked).toEqual([[run.appSlug, run.id]]);
    expect(await statusOf(run.id)).toMatchObject({ status: "done", error: null });
  });

  it("is failed when its version was never published, or the server cannot say", async () => {
    for (const published of [false, "error"] as const) {
      db = await createTestDb();
      const { run, d } = await overranBuild(published);
      await maintainAgentRuns(db, d);
      expect(await statusOf(run.id), String(published)).toMatchObject({ status: "failed" });
    }
  });
});

describe("members who asked to delete their account (#16)", () => {
  it("never starts their queued builds, and does not hold up the builds behind them", async () => {
    const [leaving, fine] = [await makeUser(db), await makeUser(db)];
    const first = await createRun(db, leaving.id, { agent: "ship_it", prompt: "queued first" }, NOW);
    const second = await createRun(db, fine.id, { agent: "ship_it", prompt: "queued second" }, new Date(NOW.getTime() + 1000));
    await db.update(users).set({ deletionRequestedAt: NOW }).where(eq(users.id, leaving.id));
    expect(await dispatchQueuedRuns(db, deps)).toEqual({ started: 1 });
    expect(await statusOf(first.id)).toMatchObject({ status: "queued", sandboxRowId: null, startedAt: null });
    await until(async () => (await statusOf(second.id)).status === "done");
  });

  it("ends a live build of theirs on the next pass", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "live" }, NOW);
    const world = scriptedProvider();
    const d = { ...deps, provider: world.provider };
    await dispatchQueuedRuns(db, d);
    await db.update(users).set({ deletionRequestedAt: NOW }).where(eq(users.id, user.id));
    expect(await maintainAgentRuns(db, d)).toMatchObject({ failed: 1 });
    expect((await statusOf(run.id)).status).toBe("failed");
  });
});

describe("members who are no longer active", () => {
  it("cancels their queued runs without holding up eligible runs behind them, and never starts them", async () => {
    const [gone, fine] = [await makeUser(db), await makeUser(db)];
    const blocked = await createRun(db, gone.id, { agent: "ship_it", prompt: "queued first" }, NOW);
    const waiting = await createRun(db, fine.id, { agent: "ship_it", prompt: "queued second" }, new Date(NOW.getTime() + 1000));
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, gone.id));
    expect(await dispatchQueuedRuns(db, deps)).toEqual({ started: 1 });
    expect(await statusOf(blocked.id)).toMatchObject({ status: "cancelled", sandboxRowId: null, startedAt: null });
    await until(async () => (await statusOf(waiting.id)).status === "done");
  });

  it("ends a live run when its owner is banned, and releases its place", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "live" }, NOW);
    const world = scriptedProvider();
    const d = { ...deps, provider: world.provider };
    await dispatchQueuedRuns(db, d);
    expect((await statusOf(run.id)).status).toBe("running");
    await db.update(users).set({ status: "banned" }).where(eq(users.id, user.id));
    expect(await maintainAgentRuns(db, d)).toMatchObject({ failed: 1 });
    expect(await statusOf(run.id)).toMatchObject({ status: "failed", sandboxRowId: null, error: "This build stopped because the account is no longer active." });
    expect(world.destroyed).toHaveLength(1);
  });
});
