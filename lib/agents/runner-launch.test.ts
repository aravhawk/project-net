import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import { makeEntry } from "@/test/mod-fixtures";
import type { Db } from "@/lib/db/core";
import { agentRuns, users } from "@/lib/db/schema";
import { getAgentProxySecret } from "./env";
import { appAddress, buildRunnerConfig, makeAppSlug } from "./runner-launch";
import { createRun } from "./runs";
import type { SandboxProvider } from "./sandbox/types";
import { verifyToken } from "./signing";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  vi.stubEnv("APPS_WORKER_URL", "https://apps-worker.example.workers.dev");
  vi.stubEnv("APPS_DOMAIN", "pnapps.example");
  vi.stubEnv("APPS_MODE", "");
});
afterEach(() => vi.unstubAllEnvs());

const NOW = new Date("2026-11-18T15:00:00Z");
const provider = { previewUrl: async (id: string, port: number) => `https://${port}-${id}.e2b.app` } as unknown as SandboxProvider;
const launchInput = { provider, sandboxId: "sbx1", proxyUrl: "https://llm.example.workers.dev" };

describe("makeAppSlug", () => {
  const ID = "7c0b25a8-1111-4222-8333-444455556666";

  it("is a short readable word, a hyphen and the whole run id, within the Worker's limit", () => {
    const slug = makeAppSlug("Study timer that roasts me when I check my phone", ID);
    expect(slug).toBe("study-7c0b25a8111142228333444455556666");
    expect(slug).toMatch(/^[a-z0-9][a-z0-9-]{2,38}$/);
    expect(makeAppSlug("Supercalifragilistic", ID)).toBe("superc-7c0b25a8111142228333444455556666");
    expect(makeAppSlug("Supercalifragilistic", ID).length).toBeLessThanOrEqual(39);
  });

  it("falls back to app when the request has no usable word", () => {
    expect(makeAppSlug("!!!", ID)).toBe("app-7c0b25a8111142228333444455556666");
    expect(makeAppSlug("☕", ID)).toBe("app-7c0b25a8111142228333444455556666");
    expect(makeAppSlug("Café planner", ID)).toBe("cafe-7c0b25a8111142228333444455556666");
  });

  it("never gives two runs the same name, even when the first digits of their ids and their requests match", () => {
    const first = makeAppSlug("Study timer", "123456aa-1111-4222-8333-444455556666");
    const second = makeAppSlug("Study timer", "123456bb-1111-4222-8333-444455556666");
    expect(first).not.toBe(second);
  });
});

describe("appAddress", () => {
  it("is a subdomain by default and a path in path mode", () => {
    expect(appAddress("timer-abc123")).toBe("https://timer-abc123.pnapps.example/");
    vi.stubEnv("APPS_MODE", "path");
    vi.stubEnv("APPS_DOMAIN", "apps.example.workers.dev");
    expect(appAddress("timer-abc123")).toBe("https://apps.example.workers.dev/timer-abc123/");
  });
});

const start = async (id: string) => (await db.update(agentRuns).set({ status: "running", startedAt: NOW }).where(eq(agentRuns.id, id)).returning())[0];

describe("buildRunnerConfig", () => {
  it("gives a new build its own address, a deploy token for it and the tenant's ports", async () => {
    const user = await makeUser(db);
    const run = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer that roasts you" }, NOW)).id);
    const config = await buildRunnerConfig(db, { ...launchInput, run, slot: 1 });
    expect(config).toMatchObject({
      runId: run.id,
      mode: "build",
      agent: "ship_it",
      version: run.id,
      source: null,
      caps: { steps: 120, minutes: 20 },
      ports: { start: 3100, end: 3199 },
      previewUrl: "https://3100-sbx1.e2b.app",
      appsUrl: "https://apps-worker.example.workers.dev",
      proxyUrl: "https://llm.example.workers.dev",
    });
    expect(config.slug).toBe(`study-${run.id.replaceAll("-", "")}`);
    expect(config.appUrl).toBe(`https://${config.slug}.pnapps.example/`);
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy")).toBe(config.slug);
    const [row] = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(row.appSlug).toBe(config.slug);
  });

  it("starts a remix at an address of its own, reading the original with a source token that cannot write", async () => {
    const owner = await makeUser(db);
    const remixer = await makeUser(db);
    const original = await createRun(db, owner.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    const project = await makeEntry(db, owner.id, { kind: "project", title: "Study timer" });
    await db.update(agentRuns).set({ appSlug: "study-timer-abc123", status: "done", entryId: project.id }).where(eq(agentRuns.id, original.id));
    const remix = await start((await createRun(db, remixer.id, { agent: "remix", prompt: "make it purple", parentRunId: original.id }, NOW)).id);
    const config = await buildRunnerConfig(db, { ...launchInput, run: remix, slot: 0 });
    expect(config).toMatchObject({ mode: "edit", agent: "remix", caps: { steps: 80, minutes: 15 } });
    expect(config.slug).not.toBe("study-timer-abc123");
    expect(config.appUrl).toBe(`https://${config.slug}.pnapps.example/`);
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy")).toBe(config.slug);
    expect(config.source?.slug).toBe("study-timer-abc123");
    expect(await verifyToken(getAgentProxySecret(), config.source!.token, "source")).toBe("study-timer-abc123");
    expect(await verifyToken(getAgentProxySecret(), config.source!.token, "deploy")).toBeNull();
    const [row] = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, remix.id));
    expect(row.appSlug).toBe(config.slug);
  });

  it("refuses a remix whose original is gone", async () => {
    const user = await makeUser(db);
    const remix = await start((await createRun(db, user.id, { agent: "remix", prompt: "make it purple", parentRunId: "00000000-0000-4000-8000-000000000000" }, NOW)).id);
    await expect(buildRunnerConfig(db, { ...launchInput, run: remix, slot: 0 })).rejects.toThrow("no longer available");
  });

  it("keeps the name it claimed when the run is launched again", async () => {
    const user = await makeUser(db);
    const run = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW)).id);
    const first = await buildRunnerConfig(db, { ...launchInput, run, slot: 0 });
    expect((await buildRunnerConfig(db, { ...launchInput, run, slot: 0 })).slug).toBe(first.slug);
  });

  it("starts a change from the address and saved source of the run it continues", async () => {
    const user = await makeUser(db);
    const parent = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    await db.update(agentRuns).set({ appSlug: "study-7c0b25a8111142228333444455556666", status: "done" }).where(eq(agentRuns.id, parent.id));
    const edit = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: parent.id }, NOW)).id);
    const config = await buildRunnerConfig(db, { ...launchInput, run: edit, slot: 0 });
    expect(config).toMatchObject({ mode: "edit", slug: "study-7c0b25a8111142228333444455556666", version: edit.id, caps: { steps: 40, minutes: 8 } });
    expect(config.source).toEqual({ token: config.deployToken, slug: "study-7c0b25a8111142228333444455556666" });
  });

  it("issues deploy and source tokens that last until the run's deadline plus five minutes, not seventy", async () => {
    const user = await makeUser(db);
    const build = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW)).id);
    const before = Math.floor(Date.now() / 1000);
    const config = await buildRunnerConfig(db, { ...launchInput, run: build, slot: 0 });
    const expires = Number(config.deployToken.split(".")[3]);
    // 20 minutes of caps, 5 of slack before the sweep fails the run, 5 more
    expect(expires - before).toBeGreaterThanOrEqual(30 * 60 - 5);
    expect(expires - before).toBeLessThanOrEqual(30 * 60 + 5);

    await db.update(agentRuns).set({ appSlug: "study-7c0b25a8111142228333444455556666", status: "done" }).where(eq(agentRuns.id, build.id));
    const edit = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: build.id }, NOW)).id);
    const editConfig = await buildRunnerConfig(db, { ...launchInput, run: edit, slot: 0 });
    expect(Number(editConfig.deployToken.split(".")[3]) - before).toBeLessThanOrEqual(18 * 60 + 5);
  });

  it("issues nothing, and claims no name, for a run that is not running or whose owner is not active", async () => {
    const user = await makeUser(db);
    const queued = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    await expect(buildRunnerConfig(db, { ...launchInput, run: queued, slot: 0 })).rejects.toMatchObject({ code: "forbidden" });

    const cancelled = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "another one" }, NOW)).id);
    await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, cancelled.id));
    await expect(buildRunnerConfig(db, { ...launchInput, run: cancelled, slot: 0 })).rejects.toMatchObject({ code: "forbidden" });

    const suspended = await makeUser(db);
    const run = await start((await createRun(db, suspended.id, { agent: "ship_it", prompt: "a third" }, NOW)).id);
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, suspended.id));
    await expect(buildRunnerConfig(db, { ...launchInput, run, slot: 0 })).rejects.toMatchObject({ code: "forbidden" });

    const slugs = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns);
    expect(slugs.every((r) => r.appSlug === null)).toBe(true);
  });

  it("refuses to start without the addresses it deploys through", async () => {
    const user = await makeUser(db);
    const run = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW)).id);
    vi.stubEnv("APPS_WORKER_URL", "");
    await expect(buildRunnerConfig(db, { ...launchInput, run, slot: 0 })).rejects.toThrow("APPS_WORKER_URL");
    vi.stubEnv("APPS_WORKER_URL", "https://apps-worker.example.workers.dev");
    await expect(buildRunnerConfig(db, { ...launchInput, proxyUrl: null, run, slot: 0 })).rejects.toThrow("LLM_PROXY_URL");
  });
});
