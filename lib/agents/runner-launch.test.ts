import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import { makeEntry } from "@/test/mod-fixtures";
import type { Db } from "@/lib/db/core";
import { agentRuns, appSlugs, users } from "@/lib/db/schema";
import { getAgentProxySecret } from "./env";
import { fakeGithubClient, FAKE_ACCOUNT } from "@/lib/github/fake";
import type { GithubClient, GithubRepo } from "@/lib/github/app";
import { disconnectGithub, saveConnection, startLaunchKit } from "./launch-kit";
import { appAddress, buildRunnerConfig, launchKitSlug, RunRefused } from "./runner-launch";
import { createRun } from "./runs";
import { describeTenant } from "./sandbox/tenancy";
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
    const run = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer that roasts you", appSlug: "study-timer" }, NOW)).id);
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
      worker: { user: describeTenant(run.id, 1).worker },
      previewUrl: "https://3100-sbx1.e2b.app",
      appsUrl: "https://apps-worker.example.workers.dev",
      proxyUrl: "https://llm.example.workers.dev",
    });
    expect(config.slug).toBe("study-timer");
    expect(config.appUrl).toBe(`https://${config.slug}.pnapps.example/`);
    const expires = Number(config.deployToken.split(".")[3]) * 1000;
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy", expires)).toBe(config.slug);
    expect(await verifyToken(getAgentProxySecret(), config.deployToken, "deploy", expires + 1)).toBeNull();
    const [row] = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(row.appSlug).toBe(config.slug);
  });

  it("names no worker for the fake provider, which has no Linux users (#1)", async () => {
    const user = await makeUser(db);
    const run = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "a timer", appSlug: "study-timer-b" }, NOW)).id);
    const config = await buildRunnerConfig(db, { ...launchInput, provider: { ...provider, name: "fake" } as unknown as SandboxProvider, run, slot: 0 });
    expect(config.worker).toBeNull();
  });

  it("starts a remix at an address of its own, reading the original with a source token that cannot write", async () => {
    const owner = await makeUser(db);
    const remixer = await makeUser(db);
    const original = await createRun(db, owner.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    const project = await makeEntry(db, owner.id, { kind: "project", title: "Study timer" });
    await db.update(agentRuns).set({ appSlug: "study-timer-abc123", status: "done", entryId: project.id }).where(eq(agentRuns.id, original.id));
    const remix = await start((await createRun(db, remixer.id, { agent: "remix", prompt: "make it purple", parentRunId: original.id, appSlug: "purple-timer" }, NOW)).id);
    const config = await buildRunnerConfig(db, { ...launchInput, run: remix, slot: 0 });
    expect(config).toMatchObject({ mode: "edit", agent: "remix", slug: "purple-timer", caps: { steps: 80, minutes: 15 } });
    expect(config.appUrl).toBe(`https://${config.slug}.pnapps.example/`);
    expect(config.source?.slug).toBe("study-timer-abc123");
    const secret = getAgentProxySecret();
    const expires = Number(config.deployToken.split(".")[3]) * 1000;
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
    const parent = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW);
    await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, parent.id));
    const edit = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: parent.id }, NOW)).id);
    const config = await buildRunnerConfig(db, { ...launchInput, run: edit, slot: 0 });
    expect(config).toMatchObject({ mode: "edit", slug: "study-timer", version: edit.id, caps: { steps: 40, minutes: 8 } });
    expect(config.source).toEqual({ token: config.deployToken, slug: "study-timer" });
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

    await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, build.id));
    const edit = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: build.id }, NOW)).id);
    const editConfig = await buildRunnerConfig(db, { ...launchInput, run: edit, slot: 0 });
    expect(Number(editConfig.deployToken.split(".")[3]) - before).toBeLessThanOrEqual(18 * 60 + 5);
  });

  it("issues nothing, and claims no further name, for a run that is not running or whose owner is not active", async () => {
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

    expect(await db.select().from(appSlugs)).toHaveLength(3);
  });

  it("issues no deploy token for an address whose record is not the owner's or has been released", async () => {
    const user = await makeUser(db);
    const other = await makeUser(db);
    const run = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW)).id);
    await db.update(appSlugs).set({ userId: other.id }).where(eq(appSlugs.slug, "study-timer"));
    await expect(buildRunnerConfig(db, { ...launchInput, run, slot: 0 })).rejects.toMatchObject({ code: "forbidden" });
    await db.update(appSlugs).set({ userId: user.id, releasedAt: NOW }).where(eq(appSlugs.slug, "study-timer"));
    await expect(buildRunnerConfig(db, { ...launchInput, run, slot: 0 })).rejects.toMatchObject({ code: "forbidden" });
    await db.update(appSlugs).set({ releasedAt: null }).where(eq(appSlugs.slug, "study-timer"));
    expect((await buildRunnerConfig(db, { ...launchInput, run, slot: 0 })).slug).toBe("study-timer");
  });

  it("refuses to deploy a change to an address that was never the member's", async () => {
    const user = await makeUser(db);
    const stranger = await makeUser(db);
    const parent = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW);
    await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, parent.id));
    const edit = await start((await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: parent.id }, NOW)).id);
    await db.update(appSlugs).set({ userId: stranger.id }).where(eq(appSlugs.slug, "study-timer"));
    await expect(buildRunnerConfig(db, { ...launchInput, run: edit, slot: 0 })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("gives a run that was queued before addresses were chosen one made from its request, and records it", async () => {
    const user = await makeUser(db);
    const [queued] = await db.insert(agentRuns).values({ userId: user.id, agent: "ship_it", prompt: "Flashcards for AP Biology", status: "running" }).returning();
    const config = await buildRunnerConfig(db, { ...launchInput, run: queued, slot: 0 });
    expect(config.slug).toBe("flashcards-for-ap-biology");
    const [record] = await db.select().from(appSlugs).where(eq(appSlugs.slug, config.slug));
    expect(record).toMatchObject({ userId: user.id, runId: queued.id, releasedAt: null });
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
    const fake = fakeGithubClient();
    const readToken = vi.fn(async (installationId: number, repo: string) => ({ ...(await fake.readToken(installationId, repo))!, token: "ghs_readonly" }));
    const before = Math.floor(Date.now() / 1000);
    const config = await buildRunnerConfig(db, { ...launchInput, run: await start(run.id), slot: 0, github: { ...fake, readToken } });
    expect(readToken).toHaveBeenCalledWith(42, "dev-account/study-timer");
    expect(config.slug).toBe(launchKitSlug(run.id));
    expect(await db.select().from(appSlugs)).toEqual([]);
    expect(config).toMatchObject({
      agent: "launch_kit",
      mode: "build",
      source: null,
      caps: { steps: 60, minutes: 10 },
      launchKit: {
        repo: "dev-account/study-timer",
        repoId: 1,
        branch: "main",
        cloneUrl: "https://github.com/dev-account/study-timer.git",
        token: "ghs_readonly",
        outputs: { readme: true, gif: true, cover: false, posts: true },
      },
    });
    expect(config.slug).toBe(`lk-${run.id.replaceAll("-", "")}`);
    expect(config.slug).toMatch(/^[a-z0-9][a-z0-9-]{2,38}$/);
    const secret = getAgentProxySecret();
    const expSeconds = Number(config.deployToken.split(".")[3]);
    expect(expSeconds - before).toBeGreaterThanOrEqual(20 * 60);
    expect(expSeconds - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(20 * 60);
    const expires = expSeconds * 1000;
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
      const now = (await github.getRepo(id, `${FAKE_ACCOUNT}/study-timer`))!;
      const readToken = vi.fn(async () => ({ token: "read-only-token", expiresAt: "2026-11-18T16:00:00Z", repo: { ...now, ...over } }));
      const later = { ...github, readToken, getRepo: vi.fn(async () => ({ ...now, ...over })) };
      return { user, run: await start(run.id), id, now, readToken, later, getRepo: later.getRepo };
    }

    it("still reads a repository that is public and the member's own, after asking GitHub again", async () => {
      const { run, readToken, later, getRepo } = await queued(fakeGithubClient());
      const config = await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later });
      expect(getRepo).toHaveBeenCalledWith(expect.any(Number), `${FAKE_ACCOUNT}/study-timer`);
      expect(readToken).toHaveBeenCalledTimes(1);
      expect(config.launchKit).toMatchObject({ repo: `${FAKE_ACCOUNT}/study-timer`, branch: "main", token: "read-only-token" });
    });

    it("asks GitHub for the repository, and again for the token, in that order", async () => {
      const { run, readToken, getRepo, later } = await queued(fakeGithubClient());
      await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later });
      expect(getRepo.mock.invocationCallOrder[0]).toBeLessThan(readToken.mock.invocationCallOrder[0]);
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

    it.each([
      ["went private after the eligibility check and before the token was minted (#7)", { isPrivate: true }],
      ["was replaced by another with the same name (#7)", { id: 999 }],
      ["became a fork (#7)", { fork: true }],
    ])("hands no token to the sandbox when the repository %s", async (_name, change) => {
      const { run, now, readToken, later } = await queued(fakeGithubClient());
      readToken.mockResolvedValue({ token: "read-only-token", expiresAt: "2026-11-18T16:00:00Z", repo: { ...now, ...change } });
      const err = (await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later }).catch((e: unknown) => e)) as Error;
      expect(err).toBeInstanceOf(RunRefused);
      expect(err.message).toContain("changed while the run waited");
    });

    it("hands no token when GitHub answers the token request with no access, because the repository is no longer public or shared (#7)", async () => {
      const { run, readToken, later } = await queued(fakeGithubClient());
      readToken.mockResolvedValue(null as never);
      const err = (await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later }).catch((e: unknown) => e)) as Error;
      expect(err).toBeInstanceOf(RunRefused);
      expect(err.message).toMatch(/no longer public or no longer shared/);
    });

    it("follows a default branch that changed while the run waited: reads the new one and keeps it as the run's branch (#28)", async () => {
      const { run, readToken, later } = await queued(fakeGithubClient(), { defaultBranch: "trunk" });
      const config = await buildRunnerConfig(db, { ...launchInput, run, slot: 0, github: later });
      expect(config.launchKit).toMatchObject({ branch: "trunk", token: "read-only-token" });
      expect(readToken).toHaveBeenCalledTimes(1);
      const [stored] = await db.select({ options: agentRuns.options }).from(agentRuns).where(eq(agentRuns.id, run.id));
      expect(stored.options?.launchKit).toMatchObject({ branch: "trunk", repoId: 1 });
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
    await expect(buildRunnerConfig(db, { ...launchInput, run: await start(bare.id), slot: 0, github: null })).rejects.toThrow("no repository");
    const run = await createRun(
      db,
      user.id,
      { agent: "launch_kit", prompt: "Launch Kit for a/b", options: { launchKit: { repo: "a/b", branch: "main", installationId: 1, outputs: { readme: true, gif: false, cover: false, posts: false } } } },
      NOW,
    );
    await expect(buildRunnerConfig(db, { ...launchInput, run: await start(run.id), slot: 0, github: null })).rejects.toThrow("GitHub is not configured");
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
