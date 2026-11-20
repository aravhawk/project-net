import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import { makeEntry } from "@/test/mod-fixtures";
import type { Db } from "@/lib/db/core";
import { agentRuns } from "@/lib/db/schema";
import { getAgentProxySecret } from "./env";
import { fakeGithubClient, FAKE_ACCOUNT } from "@/lib/github/fake";
import type { GithubClient, GithubRepo } from "@/lib/github/app";
import { disconnectGithub, saveConnection, startLaunchKit } from "./launch-kit";
import { appAddress, buildRunnerConfig, launchKitSlug, makeAppSlug, RunRefused } from "./runner-launch";
import { createRun } from "./runs";
import type { SandboxProvider } from "./sandbox/types";
import { signToken, verifyToken } from "./signing";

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
    const config = await buildRunnerConfig(db, { ...launchInput, run: { ...run, startedAt: NOW }, slot: 1 });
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
    const expires = NOW.getTime() + 30 * 60_000;
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy", expires)).toBe(config.slug);
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy", expires + 1)).toBeNull();
    const [row] = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(row.appSlug).toBe(config.slug);
  });

  it("starts a remix at an address of its own, reading the original with a source token that cannot write", async () => {
    const owner = await makeUser(db);
    const remixer = await makeUser(db);
    const original = await createRun(db, owner.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    const project = await makeEntry(db, owner.id, { kind: "project", title: "Study timer" });
    await db.update(agentRuns).set({ appSlug: "study-timer-abc123", status: "done", entryId: project.id }).where(eq(agentRuns.id, original.id));
    const remix = await createRun(db, remixer.id, { agent: "remix", prompt: "make it purple", parentRunId: original.id }, NOW);
    const config = await buildRunnerConfig(db, { ...launchInput, run: { ...remix, startedAt: NOW }, slot: 0 });
    expect(config).toMatchObject({ mode: "edit", agent: "remix", caps: { steps: 80, minutes: 15 } });
    expect(config.slug).not.toBe("study-timer-abc123");
    expect(config.appUrl).toBe(`https://${config.slug}.pnapps.example/`);
    expect(config.source?.slug).toBe("study-timer-abc123");
    const secret = getAgentProxySecret();
    const expires = NOW.getTime() + 25 * 60_000;
    expect(await verifyToken(secret, config.deployToken, "deploy", expires)).toBe(config.slug);
    expect(await verifyToken(secret, config.deployToken, "deploy", expires + 1)).toBeNull();
    expect(await verifyToken(secret, config.source!.token, "source", expires)).toBe("study-timer-abc123");
    expect(await verifyToken(secret, config.source!.token, "source", expires + 1)).toBeNull();
    expect(await verifyToken(secret, config.source!.token, "deploy", expires)).toBeNull();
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
    const config = await buildRunnerConfig(db, { ...launchInput, run: { ...edit, startedAt: NOW }, slot: 0 });
    expect(config).toMatchObject({ mode: "edit", slug: "study-timer-abc123", version: edit.id, caps: { steps: 40, minutes: 8 } });
    expect(config.source).toEqual({ token: config.deployToken, slug: "study-timer-abc123" });
    const expires = NOW.getTime() + 18 * 60_000;
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy", expires)).toBe(config.slug);
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy", expires + 1)).toBeNull();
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
        options: { launchKit: { repo: "dev-account/study-timer", repoId: 1, branch: "main", installationId: 42, outputs: { readme: true, gif: true, cover: false, posts: true } } },
      },
      NOW,
    );
    await saveConnection(db, user.id, { installationId: 42, accountLogin: "dev-account" });
    const readToken = vi.fn(async () => ({ token: "ghs_readonly", expiresAt: "2026-11-18T16:00:00Z" }));
    const config = await buildRunnerConfig(db, { ...launchInput, run: { ...run, startedAt: NOW }, slot: 0, github: { ...fakeGithubClient(), readToken } });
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
    expect(config.slug).toBe(`lk-${run.id.replaceAll("-", "")}`);
    expect(config.slug).toMatch(/^[a-z0-9][a-z0-9-]{2,38}$/);
    const secret = getAgentProxySecret();
    const expires = NOW.getTime() + 20 * 60_000;
    expect(await verifyToken(secret, config.deployToken, "artifact", expires)).toBe(config.slug);
    expect(await verifyToken(secret, config.deployToken, "artifact", expires + 1)).toBeNull();
    expect(await verifyToken(secret, config.deployToken, "deploy", expires)).toBeNull();
  });

  it("keeps the artifact address and token subject of two runs apart even when their ids start the same", async () => {
    const a = launchKitSlug("abc12300-1111-4111-8111-111111111111");
    const b = launchKitSlug("abc123ff-2222-4222-8222-222222222222");
    expect(a).not.toBe(b);
    expect(a).toHaveLength(35);
    const secret = getAgentProxySecret();
    const token = await signToken(secret, "artifact", a, 60);
    expect(await verifyToken(secret, token, "artifact")).toBe(a);
    expect(await verifyToken(secret, token, "artifact")).not.toBe(b);
  });

  describe("when the run starts after it was queued", () => {
    let installation = 100;
    async function queued(github: GithubClient, over: Partial<GithubRepo> = {}) {
      const user = await makeUser(db);
      const id = ++installation;
      await saveConnection(db, user.id, { installationId: id, accountLogin: FAKE_ACCOUNT });
      const run = await startLaunchKit(db, github, user.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: { readme: true, gif: false, cover: false, posts: false } });
      const readToken = vi.fn(async () => ({ token: "read-only-token", expiresAt: "2026-11-18T16:00:00Z" }));
      const now = (await github.getRepo(id, `${FAKE_ACCOUNT}/study-timer`))!;
      const later = { ...github, readToken, getRepo: vi.fn(async () => ({ ...now, ...over })) };
      return { user, run, id, readToken, later, getRepo: later.getRepo };
    }

    it("still reads a repository that is public and the member's own, after asking GitHub again", async () => {
      const { run, readToken, later, getRepo } = await queued(fakeGithubClient());
      const config = await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later });
      expect(getRepo).toHaveBeenCalledWith(expect.any(Number), `${FAKE_ACCOUNT}/study-timer`);
      expect(readToken).toHaveBeenCalledTimes(1);
      expect(config.launchKit?.token).toBe("read-only-token");
    });

    it.each([
      ["went private", { isPrivate: true }, /private/],
      ["became a fork", { fork: true }, /fork/],
      ["was archived", { archived: true }, /archived/],
      ["was moved to someone else", { owner: "someone" }, /someone else/],
    ])("hands no token to the sandbox when the repository %s", async (_name, change, message) => {
      const { run, readToken, later } = await queued(fakeGithubClient(), change);
      const err = (await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later }).catch((e: unknown) => e)) as Error;
      expect(err).toBeInstanceOf(RunRefused);
      expect(err.message).toMatch(message);
      expect(readToken).not.toHaveBeenCalled();
    });

    it("stops when GitHub no longer shows the repository, or it was renamed, or the member's connection changed", async () => {
      const gone = await queued(fakeGithubClient());
      gone.later.getRepo.mockResolvedValue(null as never);
      await expect(buildRunnerConfig(db, { ...launchInput, run: gone.run, slot: 0, github: gone.later })).rejects.toBeInstanceOf(RunRefused);

      const renamed = await queued(fakeGithubClient(), { fullName: `${FAKE_ACCOUNT}/renamed` });
      await expect(buildRunnerConfig(db, { ...launchInput, run: renamed.run, slot: 0, github: renamed.later })).rejects.toBeInstanceOf(RunRefused);

      const moved = await queued(fakeGithubClient());
      await saveConnection(db, moved.user.id, { installationId: 999, accountLogin: FAKE_ACCOUNT });
      await expect(buildRunnerConfig(db, { ...launchInput, run: moved.run, slot: 0, github: moved.later })).rejects.toBeInstanceOf(RunRefused);
      expect(moved.readToken).not.toHaveBeenCalled();
      expect(renamed.readToken).not.toHaveBeenCalled();
      expect(gone.readToken).not.toHaveBeenCalled();
    });

    it("does not ask GitHub for repository access while the connection is being removed", async () => {
      const { run, user, later, readToken } = await queued(fakeGithubClient());
      await disconnectGithub(db, user.id, null);
      await expect(buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later })).rejects.toBeInstanceOf(RunRefused);
      expect(later.getRepo).not.toHaveBeenCalled();
      expect(readToken).not.toHaveBeenCalled();
    });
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
