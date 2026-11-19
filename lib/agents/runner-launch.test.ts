import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentRuns } from "@/lib/db/schema";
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
  it("builds a valid slug from the first words and the run id", () => {
    const slug = makeAppSlug("A study timer that roasts me when I check my phone", "7c0b25a8-1111-4222-8333-444455556666");
    expect(slug).toBe("a-study-timer-that-roast-7c0b25");
    expect(slug).toMatch(/^[a-z0-9][a-z0-9-]{2,38}$/);
  });

  it("falls back to app when the request has no usable letters", () => {
    expect(makeAppSlug("!!!", "7c0b25a8-1111-4222-8333-444455556666")).toBe("app-7c0b25");
    expect(makeAppSlug("Café ☕ planner", "7c0b25a8-1111-4222-8333-444455556666")).toBe("cafe-planner-7c0b25");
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

describe("buildRunnerConfig", () => {
  it("gives a new build its own address, a deploy token for it and the tenant's ports", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer that roasts you" }, NOW);
    const config = await buildRunnerConfig(db, { ...launchInput, run, slot: 1 });
    expect(config).toMatchObject({
      runId: run.id,
      mode: "build",
      agent: "ship_it",
      version: run.id,
      source: null,
      launchKit: null,
      caps: { steps: 120, minutes: 20 },
      ports: { start: 3100, end: 3199 },
      previewUrl: "https://3100-sbx1.e2b.app",
      appsUrl: "https://apps-worker.example.workers.dev",
      proxyUrl: "https://llm.example.workers.dev",
    });
    expect(config.appUrl).toBe(`https://${config.slug}.pnapps.example/`);
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy")).toBe(config.slug);
    const [row] = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(row.appSlug).toBe(config.slug);
  });

  it("starts a remix at an address of its own, reading the original with a source token that cannot write", async () => {
    const owner = await makeUser(db);
    const remixer = await makeUser(db);
    const original = await createRun(db, owner.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    await db.update(agentRuns).set({ appSlug: "study-timer-abc123", status: "done" }).where(eq(agentRuns.id, original.id));
    const remix = await createRun(db, remixer.id, { agent: "remix", prompt: "make it purple", parentRunId: original.id }, NOW);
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
    const remix = await createRun(db, user.id, { agent: "remix", prompt: "make it purple", parentRunId: "00000000-0000-4000-8000-000000000000" }, NOW);
    await expect(buildRunnerConfig(db, { ...launchInput, run: remix, slot: 0 })).rejects.toThrow("no longer available");
  });

  it("starts a change from the address and saved source of the run it continues", async () => {
    const user = await makeUser(db);
    const parent = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    await db.update(agentRuns).set({ appSlug: "study-timer-abc123", status: "done" }).where(eq(agentRuns.id, parent.id));
    const edit = await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: parent.id }, NOW);
    const config = await buildRunnerConfig(db, { ...launchInput, run: edit, slot: 0 });
    expect(config).toMatchObject({ mode: "edit", slug: "study-timer-abc123", version: edit.id, caps: { steps: 40, minutes: 8 } });
    expect(config.source).toEqual({ token: config.deployToken, slug: "study-timer-abc123" });
  });

  it("gives a Launch Kit run its own artifact address and a token that can only read its repository", async () => {
    const user = await makeUser(db);
    const run = await createRun(
      db,
      user.id,
      {
        agent: "launch_kit",
        prompt: "Launch Kit for dev-account/study-timer",
        repoUrl: "https://github.com/dev-account/study-timer",
        options: { launchKit: { repo: "dev-account/study-timer", branch: "main", installationId: 42, outputs: { readme: true, gif: true, cover: false, posts: true } } },
      },
      NOW,
    );
    const readToken = vi.fn(async () => ({ token: "ghs_readonly", expiresAt: "2026-11-18T16:00:00Z" }));
    const config = await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: { readToken } as never });
    expect(readToken).toHaveBeenCalledWith(42, "dev-account/study-timer");
    expect(config).toMatchObject({
      agent: "launch_kit",
      mode: "build",
      source: null,
      caps: { steps: 60, minutes: 10 },
      launchKit: {
        repo: "dev-account/study-timer",
        branch: "main",
        cloneUrl: "https://github.com/dev-account/study-timer.git",
        token: "ghs_readonly",
        outputs: { readme: true, gif: true, cover: false, posts: true },
      },
    });
    expect(config.slug).toBe(`lk-${run.id.replaceAll("-", "").slice(0, 6)}`);
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy")).toBe(config.slug);
  });

  it("refuses a Launch Kit run with no repository or no GitHub connection", async () => {
    const user = await makeUser(db);
    const bare = await createRun(db, user.id, { agent: "launch_kit", prompt: "Launch Kit for nothing" }, NOW);
    await expect(buildRunnerConfig(db, { ...launchInput, run: bare, slot: 0, github: null })).rejects.toThrow("no repository");
    const run = await createRun(
      db,
      user.id,
      { agent: "launch_kit", prompt: "Launch Kit for a/b", options: { launchKit: { repo: "a/b", branch: "main", installationId: 1, outputs: { readme: true, gif: false, cover: false, posts: false } } } },
      NOW,
    );
    await expect(buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: null })).rejects.toThrow("GitHub is not configured");
  });

  it("refuses to start without the addresses it deploys through", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    vi.stubEnv("APPS_WORKER_URL", "");
    await expect(buildRunnerConfig(db, { ...launchInput, run, slot: 0 })).rejects.toThrow("APPS_WORKER_URL");
    vi.stubEnv("APPS_WORKER_URL", "https://apps-worker.example.workers.dev");
    await expect(buildRunnerConfig(db, { ...launchInput, proxyUrl: null, run, slot: 0 })).rejects.toThrow("LLM_PROXY_URL");
  });
});
