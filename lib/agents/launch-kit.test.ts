import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentRuns, githubInstallations } from "@/lib/db/schema";
import { fakeGithubClient, FAKE_ACCOUNT } from "@/lib/github/fake";
import type { GithubClient } from "@/lib/github/app";
import { posix } from "node:path";
import { disconnectGithub, getConnection, listRepoChoices, loadReadmeComparison, openLaunchKitPullRequest, placeDemoLink, saveConnection, signReadmePreview, startLaunchKit } from "./launch-kit";
import { UserError } from "@/lib/errors";
import { ingestEvents } from "./runs";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

const ALL = { readme: true, gif: true, cover: true, posts: true };

async function connected() {
  const user = await makeUser(db);
  await saveConnection(db, user.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
  return user;
}

async function finishedRun(userId: string, client = fakeGithubClient(), events: Parameters<typeof ingestEvents>[2] = []) {
  const run = await startLaunchKit(db, client, userId, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: ALL });
  await db.update(agentRuns).set({ status: "running", appSlug: "lk-abc123" }).where(eq(agentRuns.id, run.id));
  await ingestEvents(db, run.id, [
    { kind: "artifact", type: "readme", name: "readme.md", text: "# study-timer\n\n![demo](docs/demo.gif)\n" },
    { kind: "artifact", type: "gif", name: "demo.gif", bytes: 3 },
    ...events,
    { kind: "done", summary: "ok" },
  ]);
  return run;
}

describe("connection", () => {
  it("keeps one installation per member and refuses one that belongs to someone else", async () => {
    const a = await makeUser(db);
    const b = await makeUser(db);
    await saveConnection(db, a.id, { installationId: 1, accountLogin: "a" });
    await saveConnection(db, a.id, { installationId: 2, accountLogin: "a" });
    expect((await getConnection(db, a.id))?.installationId).toBe(2);
    await expect(saveConnection(db, b.id, { installationId: 2, accountLogin: "b" })).rejects.toThrow("another member");
  });

  it("forgets the connection and uninstalls on GitHub", async () => {
    const user = await connected();
    const uninstall = vi.fn(async () => undefined);
    await disconnectGithub(db, user.id, { uninstall } as unknown as GithubClient);
    expect(uninstall).toHaveBeenCalledWith(1);
    expect(await db.select().from(githubInstallations).where(eq(githubInstallations.userId, user.id))).toEqual([]);
  });
});

describe("listRepoChoices", () => {
  it("marks private, forked, archived and other people's repositories as unusable with a reason", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const base = await client.listRepos(1);
    const other = { ...base[0], fullName: "someone/else", owner: "someone", name: "else" };
    const choices = await listRepoChoices(db, user.id, { ...client, listRepos: async () => [...base, other] });
    const by = Object.fromEntries(choices!.repos.map((r) => [r.name, r]));
    expect(by["study-timer"].eligible).toBe(true);
    expect(by["journal-notes"].reason).toContain("private");
    expect(by["forked-library"].reason).toContain("fork");
    expect(by["old-experiment"].reason).toContain("archived");
    expect(by["else"].reason).toContain("someone else");
  });

  it("is null without a connection", async () => {
    const user = await makeUser(db);
    expect(await listRepoChoices(db, user.id, fakeGithubClient())).toBeNull();
  });
});

describe("startLaunchKit", () => {
  it("queues a run that remembers the repository, its branch, the installation and the outputs", async () => {
    const user = await connected();
    const run = await startLaunchKit(db, fakeGithubClient(), user.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: { ...ALL, gif: false } });
    expect(run).toMatchObject({ agent: "launch_kit", status: "queued", title: "Launch Kit: dev-account/study-timer", repoUrl: "https://github.com/dev-account/study-timer" });
    expect(run.options).toEqual({ launchKit: { repo: "dev-account/study-timer", repoId: 1, branch: "main", installationId: 1, outputs: { readme: true, gif: false, cover: true, posts: true } } });
  });

  it("checks the chosen repository directly, so one beyond the first pages of the list can be chosen (#44)", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const listRepos = vi.fn(async () => []);
    const run = await startLaunchKit(db, { ...client, listRepos }, user.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: ALL });
    expect(run.options?.launchKit).toMatchObject({ repo: "dev-account/study-timer", repoId: 1 });
    expect(listRepos).not.toHaveBeenCalled();
    await expect(startLaunchKit(db, client, user.id, { repo: "dev-account/study-timer/../x", outputs: ALL })).rejects.toThrow("Choose a repository");
    await expect(startLaunchKit(db, client, user.id, { repo: "other-person/study-timer", outputs: ALL })).rejects.toThrow("cannot see that repository");
  });

  it("refuses an unusable repository, an unknown one, no outputs and a missing connection", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    await expect(startLaunchKit(db, client, user.id, { repo: `${FAKE_ACCOUNT}/journal-notes`, outputs: ALL })).rejects.toThrow("private");
    await expect(startLaunchKit(db, client, user.id, { repo: "dev-account/nope", outputs: ALL })).rejects.toThrow("cannot see that repository");
    await expect(startLaunchKit(db, client, user.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: { readme: false, gif: false, cover: false, posts: false } })).rejects.toThrow("at least one");
    const stranger = await makeUser(db);
    await expect(startLaunchKit(db, client, stranger.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: ALL })).rejects.toThrow("Connect GitHub first");
    await expect(startLaunchKit(db, null, user.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: ALL })).rejects.toThrow("not available");
  });
});

describe("openLaunchKitPullRequest", () => {
  it("commits the README and the GIF it points to, opens one pull request and remembers it", async () => {
    const user = await connected();
    const openPullRequest = vi.fn<GithubClient["openPullRequest"]>(async () => ({ url: "https://github.com/dev-account/study-timer/pull/4", number: 4 }));
    const client = { ...fakeGithubClient(), openPullRequest };
    const run = await finishedRun(user.id, client);
    const fetchFile = vi.fn(async () => ({ bytes: Buffer.from([1, 2, 3]), contentType: "image/gif" }));

    expect(await openLaunchKitPullRequest(db, client, user.id, run.id, fetchFile)).toEqual({ url: "https://github.com/dev-account/study-timer/pull/4" });
    const input = openPullRequest.mock.calls[0][0];
    expect(input).toMatchObject({ installationId: 1, repo: "dev-account/study-timer", baseBranch: "main", branch: `pn/launch-kit-${run.id.slice(0, 8)}`, title: "Rewrite the README" });
    expect(input.files.map((f) => f.path)).toEqual(["README.md", "docs/demo.gif"]);
    expect(input.files[0].content).toContain("docs/demo.gif");
    expect((await db.select().from(agentRuns).where(eq(agentRuns.id, run.id)))[0].prUrl).toBe("https://github.com/dev-account/study-timer/pull/4");

    expect(await openLaunchKitPullRequest(db, client, user.id, run.id, fetchFile)).toEqual({ url: "https://github.com/dev-account/study-timer/pull/4" });
    expect(openPullRequest).toHaveBeenCalledTimes(1);
  });

  it.each(["README.md", "readme.markdown", "docs/Readme.md", ".github/README.md", "a/b/README.md"])("points the README at %s to the GIF it commits, relative to the README", async (readmePath) => {
    const user = await connected();
    const openPullRequest = vi.fn<GithubClient["openPullRequest"]>(async () => ({ url: "https://github.com/dev-account/study-timer/pull/4", number: 4 }));
    const client = { ...fakeGithubClient(), openPullRequest, getReadme: async () => ({ path: readmePath, text: "old" }) } as GithubClient;
    const run = await finishedRun(user.id, client);
    await openLaunchKitPullRequest(db, client, user.id, run.id, async () => ({ bytes: Buffer.from([1, 2, 3]), contentType: "image/gif" }));
    const { files } = openPullRequest.mock.calls[0][0];
    const committedReadme = files.find((f) => f.path === readmePath)!.content as string;
    const target = /!\[demo\]\(([^)]+)\)/.exec(committedReadme)![1];
    expect(files.map((f) => f.path)).toContain(posix.join(posix.dirname(readmePath), target));

    const artifacts = [{ type: "readme" as const, name: "readme.md", text: "# t\n\n![demo](docs/demo.gif)\n" }];
    expect((await loadReadmeComparison(db, client, run, artifacts))?.after).toBe(`# t\n\n![demo](${target})\n`);
  });

  it("only rewrites links to the committed GIF", () => {
    const text = "![a](docs/demo.gif) ![b](./docs/demo.gif) <img src=\"docs/demo.gif\"> ![c](other/docs/demo.gif) ![d](https://x.test/docs/demo.gif) docs/demo.gifs";
    expect(placeDemoLink(text, "README.md")).toBe(text);
    expect(placeDemoLink(text, "docs/README.md")).toBe("![a](demo.gif) ![b](demo.gif) <img src=\"demo.gif\"> ![c](other/docs/demo.gif) ![d](https://x.test/docs/demo.gif) demo.gifs");
    expect(placeDemoLink("![a](docs/demo.gif)", ".github/README.md")).toBe("![a](../docs/demo.gif)");
  });

  it("leaves the GIF out when the README does not point to it, and frees the run again when GitHub fails", async () => {
    const user = await connected();
    const openPullRequest = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue({ url: "https://github.com/x/y/pull/1", number: 1 });
    const client = { ...fakeGithubClient(), openPullRequest } as GithubClient;
    const run = await startLaunchKit(db, client, user.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: ALL });
    await db.update(agentRuns).set({ status: "running" }).where(eq(agentRuns.id, run.id));
    await ingestEvents(db, run.id, [
      { kind: "artifact", type: "readme", name: "readme.md", text: "# plain\n" },
      { kind: "artifact", type: "gif", name: "demo.gif" },
      { kind: "done" },
    ]);
    const fetchFile = vi.fn();
    await expect(openLaunchKitPullRequest(db, client, user.id, run.id, fetchFile)).rejects.toThrow("boom");
    expect((await db.select().from(agentRuns).where(eq(agentRuns.id, run.id)))[0].prUrl).toBeNull();
    await openLaunchKitPullRequest(db, client, user.id, run.id, fetchFile);
    expect(fetchFile).not.toHaveBeenCalled();
    expect((openPullRequest.mock.calls[1][0] as Parameters<GithubClient["openPullRequest"]>[0]).files.map((f) => f.path)).toEqual(["README.md"]);
  });

  it("refuses another member's run, an unfinished run, a run with no README and a lost connection", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const other = await makeUser(db);
    await expect(openLaunchKitPullRequest(db, client, other.id, run.id)).rejects.toThrow("not found");

    const queued = await startLaunchKit(db, client, user.id, { repo: `${FAKE_ACCOUNT}/study-timer`, outputs: ALL });
    await expect(openLaunchKitPullRequest(db, client, user.id, queued.id)).rejects.toThrow("not finished");

    const bare = await startLaunchKit(db, client, user.id, { repo: `${FAKE_ACCOUNT}/robot-arm-controller`, outputs: ALL });
    await db.update(agentRuns).set({ status: "running" }).where(eq(agentRuns.id, bare.id));
    await ingestEvents(db, bare.id, [{ kind: "done" }]);
    await expect(openLaunchKitPullRequest(db, client, user.id, bare.id)).rejects.toThrow("did not write a README");

    const fresh = await finishedRun(user.id, client);
    await db.delete(githubInstallations).where(eq(githubInstallations.userId, user.id));
    await expect(openLaunchKitPullRequest(db, client, user.id, fresh.id)).rejects.toThrow("Connect GitHub again");
  });
});

describe("loadReadmeComparison", () => {
  it("pairs the README the run wrote with the one in the repository, and writes into an existing .md path", async () => {
    const user = await connected();
    const client = { ...fakeGithubClient(), getReadme: async () => ({ path: "docs/Readme.md", text: "old" }) } as GithubClient;
    const run = await finishedRun(user.id, client);
    const artifacts = [{ type: "readme" as const, name: "readme.md", text: "new" }];
    expect(await loadReadmeComparison(db, client, run, artifacts)).toEqual({ path: "docs/Readme.md", before: "old", after: "new" });
    expect(await loadReadmeComparison(db, client, run, [])).toBeNull();
    const none = { ...client, getReadme: async () => null } as GithubClient;
    expect(await loadReadmeComparison(db, none, run, artifacts)).toEqual({ path: "README.md", before: null, after: "new" });
  });
});

describe("reviewing and opening a Launch Kit pull request", () => {
  const artifact = { type: "readme" as const, name: "readme.md", text: "# study-timer\n\n![demo](docs/demo.gif)\n" };
  const gif = async () => ({ bytes: Buffer.from([1, 2, 3]), contentType: "image/gif" });
  const pull = { url: "https://github.com/dev-account/study-timer/pull/4", number: 4 };

  it.each(["private", "transferred", "replaced", "disconnected"] as const)("only shows the stored draft when the repository is %s after the run", async (change) => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const repo = (await client.getRepo(1, `${FAKE_ACCOUNT}/study-timer`))!;
    const getRepo = vi.fn(async () => ({ ...repo, id: change === "replaced" ? repo.id + 1 : repo.id, isPrivate: change === "private", owner: change === "transferred" ? "someone-else" : repo.owner }));
    const getReadme = vi.fn(client.getReadme);
    const openPullRequest = vi.fn(client.openPullRequest);
    if (change === "disconnected") await disconnectGithub(db, user.id, client);
    const changed = { ...client, getRepo, getReadme, openPullRequest };

    expect(await loadReadmeComparison(db, changed, run, [artifact])).toMatchObject({ after: artifact.text, before: null, unavailable: expect.any(String) });
    await expect(openLaunchKitPullRequest(db, changed, user.id, run.id, gif)).rejects.toMatchObject({ code: "invalid" });
    expect(getReadme).not.toHaveBeenCalled();
    expect(openPullRequest).not.toHaveBeenCalled();
    if (change === "disconnected") expect(getRepo).not.toHaveBeenCalled();
  });

  describe("when the default branch changed after the run read the repository (#28)", () => {
    const branchChanged = async () => {
      const user = await connected();
      const client = fakeGithubClient();
      const run = await finishedRun(user.id, client);
      const repo = (await client.getRepo(1, `${FAKE_ACCOUNT}/study-timer`))!;
      const getReadme = vi.fn(client.getReadme);
      const openPullRequest = vi.fn(client.openPullRequest);
      const github = { ...client, getRepo: vi.fn(async () => ({ ...repo, defaultBranch: "trunk" })), getReadme, openPullRequest };
      const queuedOthers = async () => (await db.select().from(agentRuns).where(eq(agentRuns.userId, user.id))).filter((r) => r.id !== run.id);
      return { user, run, github, getReadme, openPullRequest, queuedOthers };
    };

    it("shows the stored draft with a note and does not compare it with the new branch", async () => {
      const { run, github, getReadme } = await branchChanged();
      expect(await loadReadmeComparison(db, github, run, [artifact])).toMatchObject({ before: null, after: artifact.text, unavailable: expect.stringContaining("main to trunk") });
      expect(getReadme).not.toHaveBeenCalled();
    });

    it("writes nothing from the old branch: opening the pull request queues one new run on the new branch and opens nothing", async () => {
      const { user, run, github, getReadme, openPullRequest, queuedOthers } = await branchChanged();
      await expect(openLaunchKitPullRequest(db, github, user.id, run.id, gif)).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("was queued") });
      const [next] = await queuedOthers();
      expect(next).toMatchObject({ agent: "launch_kit", status: "queued", repoUrl: run.repoUrl });
      expect(next.options?.launchKit).toEqual({ ...run.options!.launchKit, branch: "trunk" });
      const [old] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
      expect(old.options?.launchKit?.regeneratedAs).toBe(next.id);
      expect(old.prUrl).toBeNull();
      expect(getReadme).not.toHaveBeenCalled();
      expect(openPullRequest).not.toHaveBeenCalled();

      await expect(openLaunchKitPullRequest(db, github, user.id, run.id, gif)).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("was queued") });
      expect(await queuedOthers()).toHaveLength(1);
      expect(await loadReadmeComparison(db, github, { ...run, options: old.options }, [artifact])).toMatchObject({ unavailable: expect.stringContaining("was queued") });
    });

    it("queues nothing when the new run is refused, and tries again on the next request", async () => {
      const { user, run, github, queuedOthers } = await branchChanged();
      const busy = await db.insert(agentRuns).values([{ userId: user.id, agent: "ship_it", prompt: "one", status: "queued" }, { userId: user.id, agent: "ship_it", prompt: "two", status: "queued" }]).returning({ id: agentRuns.id });
      await expect(openLaunchKitPullRequest(db, github, user.id, run.id, gif)).rejects.toMatchObject({ code: "too_many_active" });
      const [stillOld] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
      expect(stillOld.options?.launchKit?.regeneratedAs).toBeUndefined();
      expect(stillOld.prUrl).toBeNull();
      await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, busy[0].id));
      await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, busy[1].id));
      await expect(openLaunchKitPullRequest(db, github, user.id, run.id, gif)).rejects.toMatchObject({ code: "conflict" });
      expect((await queuedOthers()).filter((r) => r.agent === "launch_kit")).toHaveLength(1);
    });
  });

  it("does not present an outage as a new file or allow the draft to be opened on GitHub", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const openPullRequest = vi.fn(client.openPullRequest);
    const offline = { ...client, getReadme: vi.fn().mockRejectedValue(new Error("offline")), openPullRequest };

    expect(await loadReadmeComparison(db, offline, run, [artifact])).toEqual({ path: "README.md", before: null, after: artifact.text, unavailable: expect.stringContaining("could not be reached") });
    await expect(openLaunchKitPullRequest(db, offline, user.id, run.id, gif)).rejects.toMatchObject({ code: "unavailable" });
    expect(openPullRequest).not.toHaveBeenCalled();
  });

  it("keeps an old draft visible without trusting a legacy repository name on its own", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const options = { launchKit: { ...run.options!.launchKit!, repoId: undefined } };
    await db.update(agentRuns).set({ options }).where(eq(agentRuns.id, run.id));
    const getRepo = vi.fn(client.getRepo);
    const github = { ...client, getRepo };

    expect(await loadReadmeComparison(db, github, { ...run, options }, [artifact])).toMatchObject({ after: artifact.text, unavailable: expect.stringContaining("Start a new run") });
    await expect(openLaunchKitPullRequest(db, github, user.id, run.id, gif)).rejects.toThrow("Start a new run");
    expect(getRepo).not.toHaveBeenCalled();
  });

  it("requires approval of the current successful preview before writing", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const openPullRequest = vi.fn(async () => pull);
    const current = { ...client, getReadme: async () => ({ path: "docs/README.md", text: "new on GitHub" }), openPullRequest };
    const before = (await loadReadmeComparison(db, client, run, [artifact]))!;
    const approval = signReadmePreview(run.id, before);
    await expect(openLaunchKitPullRequest(db, current, user.id, run.id, gif, { approval: "" })).rejects.toMatchObject({ code: "conflict" });
    await expect(openLaunchKitPullRequest(db, current, user.id, run.id, gif, { approval })).rejects.toMatchObject({ code: "conflict" });
    expect(openPullRequest).not.toHaveBeenCalled();
    const latest = (await loadReadmeComparison(db, current, run, [artifact]))!;
    await expect(openLaunchKitPullRequest(db, current, user.id, run.id, gif, { approval: signReadmePreview(run.id, latest) })).resolves.toEqual({ url: pull.url });
    expect(openPullRequest).toHaveBeenCalledTimes(1);
  });

  it("does not take over a fresh claim, but reconciles a PR left behind by an expired or old-style claim", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const now = Date.now();
    const findOpenPullRequest = vi.fn(async () => pull);
    const getReadme = vi.fn(client.getReadme);
    const openPullRequest = vi.fn(client.openPullRequest);
    const github = { ...client, findOpenPullRequest, getReadme, openPullRequest };
    const setClaim = (prUrl: string) => db.update(agentRuns).set({ prUrl }).where(eq(agentRuns.id, run.id));
    await setClaim(`pending:${now - 1}`);
    await expect(openLaunchKitPullRequest(db, github, user.id, run.id, gif, { now })).rejects.toMatchObject({ code: "conflict" });
    expect(findOpenPullRequest).not.toHaveBeenCalled();

    for (const claim of [`pending:${now - 11 * 60_000}`, "pending"]) {
      await setClaim(claim);
      await expect(openLaunchKitPullRequest(db, github, user.id, run.id, async () => null, { now })).resolves.toEqual({ url: pull.url });
      const [saved] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
      expect(saved.prUrl).toBe(pull.url);
    }
    expect(findOpenPullRequest).toHaveBeenCalledTimes(2);
    expect(getReadme).not.toHaveBeenCalled();
    expect(openPullRequest).not.toHaveBeenCalled();
  });

  it("does not let a stale failure release a newer claim", async () => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const newerClaim = `pending:${Date.now() + 60_000}:another-request`;
    const github = { ...client, openPullRequest: async () => {
      await db.update(agentRuns).set({ prUrl: newerClaim }).where(eq(agentRuns.id, run.id));
      throw new Error("old request failed");
    } };
    await expect(openLaunchKitPullRequest(db, github, user.id, run.id, gif)).rejects.toThrow("old request failed");
    const [saved] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(saved.prUrl).toBe(newerClaim);
  });

  it.each([
    ["missing", "invalid", "no longer stored"],
    ["unavailable", "unavailable", "could not be read"],
  ] as const)("leaves the repository untouched when a linked demo is %s", async (state, code, message) => {
    const user = await connected();
    const client = fakeGithubClient();
    const run = await finishedRun(user.id, client);
    const openPullRequest = vi.fn(client.openPullRequest);
    const fetchFile = async () => {
      if (state === "unavailable") throw new UserError("The run's files could not be read right now.", "unavailable");
      return null;
    };
    await expect(openLaunchKitPullRequest(db, { ...client, openPullRequest }, user.id, run.id, fetchFile)).rejects.toMatchObject({ code, message: expect.stringContaining(message) });
    expect(openPullRequest).not.toHaveBeenCalled();
    const [saved] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(saved.prUrl).toBeNull();
  });
});
