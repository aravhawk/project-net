import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentEvents, agentRuns, entries, spaces, users, type AgentRun } from "@/lib/db/schema";
import { createGithubClient } from "@/lib/github/app";
import { fakeGithubClient, FAKE_ACCOUNT } from "@/lib/github/fake";
import { saveConnection } from "./launch-kit";
import { recordRequest } from "./metering";
import { parseDraft, parsePortfolioJob } from "./portfolio";
import { runPortfolioJob } from "./portfolio-job";
import { MAX_PORTFOLIO_JOB_BYTES } from "./portfolio";
import { dispatchToRelay, fakeDispatch, gatherSources, listPortfolioEntries, maxLinesFor, resumeQueuedPortfolios, startPortfolio } from "./portfolio-run";
import { runDeadlineMinutes } from "./runner-launch";
import { createRun, getRun, ingestEvents, readEvents } from "./runs";

let db: Db;
let spaceId: string;
beforeEach(async () => {
  db = await createTestDb();
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning({ id: spaces.id });
  spaceId = s.id;
});

async function entry(authorId: string, over: Partial<typeof entries.$inferInsert> = {}) {
  const [row] = await db
    .insert(entries)
    .values({ kind: "project", authorId, spaceId, title: "Study timer", summary: "A 25 minute timer that roasts you when you leave the tab.", bodyMd: "Built in three weeks.", ...over })
    .returning();
  return row;
}

describe("listPortfolioEntries", () => {
  it("lists only the member's own published projects and research", async () => {
    const me = await makeUser(db);
    const other = await makeUser(db);
    const mine = await entry(me.id);
    await entry(me.id, { kind: "research", title: "Tides" });
    await entry(me.id, { kind: "note", title: null });
    await entry(me.id, { title: "Gone", deletedAt: new Date() });
    await entry(me.id, { title: "Hidden", hiddenAt: new Date() });
    await entry(other.id, { title: "Theirs" });
    const list = await listPortfolioEntries(db, me.id);
    expect(list.map((e) => e.title).sort()).toEqual(["Study timer", "Tides"]);
    expect(list.find((e) => e.id === mine.id)?.kind).toBe("project");
  });
});

describe("gatherSources", () => {
  it("numbers the entry, its updates and the commits of a linked public repository the member owns", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const project = await entry(me.id, { links: [{ label: "Code", url: "https://github.com/" + FAKE_ACCOUNT + "/study-timer" }] });
    await entry(me.id, { kind: "update", parentId: project.id, title: null, bodyMd: "Added the streak counter." });
    const sources = await gatherSources(db, fakeGithubClient(), me.id, [project.id]);
    expect(sources.map((s) => s.id)).toEqual(["S1", "S2", "S3", "S4", "S5"]);
    expect(sources.map((s) => s.kind)).toEqual(["project", "update", "commit", "commit", "commit"]);
    expect(sources[0]).toMatchObject({ label: "Study timer", url: "/e/" + project.id });
    expect(sources[0].text).toContain("Summary: A 25 minute timer");
    expect(sources[2].url).toContain("https://github.com/" + FAKE_ACCOUNT + "/study-timer/commit/");
  });

  it("skips commits for a private repository, someone else's repository, or no connection", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const priv = await entry(me.id, { title: "Notes", links: [{ label: "Code", url: "https://github.com/" + FAKE_ACCOUNT + "/journal-notes" }] });
    const foreign = await entry(me.id, { title: "Library", links: [{ label: "Code", url: "https://github.com/someone/else" }] });
    const listCommits = vi.fn(async () => []);
    const client = { ...fakeGithubClient(), listCommits };
    expect((await gatherSources(db, client, me.id, [priv.id, foreign.id])).map((s) => s.kind)).toEqual(["project", "project"]);
    expect(listCommits).not.toHaveBeenCalled();

    const lone = await makeUser(db);
    const unlinked = await entry(lone.id, { links: [{ label: "Code", url: "https://github.com/" + FAKE_ACCOUNT + "/study-timer" }] });
    expect((await gatherSources(db, client, lone.id, [unlinked.id])).map((s) => s.kind)).toEqual(["project"]);
  });

  it("refuses an entry that is not the member's own or is deleted", async () => {
    const me = await makeUser(db);
    const other = await makeUser(db);
    const theirs = await entry(other.id);
    const gone = await entry(me.id, { deletedAt: new Date() });
    await expect(gatherSources(db, null, me.id, [theirs.id])).rejects.toThrow("not found");
    await expect(gatherSources(db, null, me.id, [gone.id])).rejects.toThrow("not found");
  });

  it("carries the date and the tags to the model, and keeps a long body within the limit", async () => {
    const me = await makeUser(db);
    const long = await entry(me.id, { tags: ["robotics"], bodyMd: "x".repeat(10_000) });
    const [source] = await gatherSources(db, null, me.id, [long.id]);
    expect(source.text).toContain("Tags: robotics");
    expect(source.text).toMatch(/Published: \d{4}-\d{2}-\d{2}/);
    expect(source.text.length).toBeLessThanOrEqual(3000);
  });
});

describe("gatherSources limits", () => {
  const link = (name: string) => [{ label: "Code", url: "https://github.com/" + FAKE_ACCOUNT + "/" + name }];
  const bigCommits = async () => Array.from({ length: 10 }, (_, i) => ({ sha: "abcdef" + i + "1234", message: "m".repeat(2990) + i, date: "2026-11-03T10:00:00Z", url: "https://github.com/x/commit/" + i }));

  it("asks for the connected account's own commits only", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const project = await entry(me.id, { links: link("study-timer") });
    const listCommits = vi.fn(async () => []);
    await gatherSources(db, { ...fakeGithubClient(), listCommits }, me.id, [project.id]);
    expect(listCommits).toHaveBeenCalledWith(1, FAKE_ACCOUNT + "/study-timer", 10, FAKE_ACCOUNT);
  });

  it("reads no commits when the repository turns private after the repository list and before the commits read, though the installation can still reach it (#7)", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const apiRepo = (over: Record<string, unknown> = {}) => ({ id: 1, full_name: FAKE_ACCOUNT + "/study-timer", name: "study-timer", owner: { login: FAKE_ACCOUNT }, description: null, private: false, fork: false, archived: false, default_branch: "main", pushed_at: null, html_url: "https://github.com/" + FAKE_ACCOUNT + "/study-timer", ...over });
    const calls: string[] = [];
    let private_ = false;
    const stub = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push((init?.method ?? "GET") + " " + url.pathname);
      if (url.pathname.endsWith("/access_tokens")) return Response.json({ token: "ghs_t", expires_at: "2026-12-01T00:00:00Z" }, { status: 201 });
      if (url.pathname === "/installation/repositories") {
        const listed = Response.json({ repositories: [apiRepo()] });
        private_ = true;
        return listed;
      }
      if (url.pathname === "/repos/" + FAKE_ACCOUNT + "/study-timer") return Response.json(apiRepo({ private: private_ }));
      if (url.pathname.endsWith("/commits")) return Response.json([{ sha: "abc1234", html_url: "https://github.com/x/commit/abc1234", author: { login: FAKE_ACCOUNT }, commit: { message: "private work", author: { date: "2026-11-03T10:00:00Z" } } }]);
      return Response.json({ message: "unexpected" }, { status: 500 });
    }) as unknown as typeof fetch;
    const client = createGithubClient({ appId: "1", slug: "pn", privateKey, clientId: "c", clientSecret: "s" }, stub);
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const project = await entry(me.id, { title: "Study timer", links: link("study-timer") });
    const sources = await gatherSources(db, client, me.id, [project.id]);
    expect(sources.map((x) => x.kind)).toEqual(["project"]);
    expect(calls).toContain("GET /repos/" + FAKE_ACCOUNT + "/study-timer");
    expect(calls.some((c) => c.endsWith("/commits"))).toBe(false);
  });

  it("keeps the other sources when reading the commits fails (#7)", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const project = await entry(me.id, { title: "Study timer", links: link("study-timer") });
    const client = { ...fakeGithubClient(), listCommits: vi.fn(async () => { throw new Error("GitHub is down"); }) };
    expect((await gatherSources(db, client, me.id, [project.id])).map((x) => x.kind)).toEqual(["project"]);
    expect(client.listCommits).toHaveBeenCalledTimes(1);
  });

  it("keeps the newest four updates of each project, breaking ties by id (#27)", async () => {
    const me = await makeUser(db);
    const a = await entry(me.id, { title: "A" });
    const b = await entry(me.id, { title: "B" });
    const at = new Date("2026-11-01T00:00:00Z");
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    for (let n = 1; n <= 6; n++) await entry(me.id, { id: id(n), kind: "update", parentId: a.id, title: null, bodyMd: `a${n}`, publishedAt: at });
    for (let n = 11; n <= 12; n++) await entry(me.id, { id: id(n), kind: "update", parentId: b.id, title: null, bodyMd: `b${n}`, publishedAt: new Date(at.getTime() + n) });
    const sources = await gatherSources(db, null, me.id, [a.id, b.id]);
    const updates = (project: string) => sources.filter((s) => s.kind === "update" && s.project === sources.find((p) => p.label === project)?.id).map((s) => s.text.split("\n").at(-1));
    expect(updates("A")).toEqual(["a6", "a5", "a4", "a3"]);
    expect(updates("B")).toEqual(["b12", "b11"]);
  });

  it("ties each update and commit to its project", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const a = await entry(me.id, { title: "A", links: link("study-timer") });
    const b = await entry(me.id, { title: "B" });
    await entry(me.id, { kind: "update", parentId: b.id, title: null, bodyMd: "Added a joint." });
    const sources = await gatherSources(db, fakeGithubClient(), me.id, [a.id, b.id]);
    const idOf = (title: string) => sources.find((s) => s.label === title)!.id;
    for (const s of sources.filter((x) => x.kind === "commit")) expect(s.project).toBe(idOf("A"));
    expect(sources.find((s) => s.kind === "update")?.project).toBe(idOf("B"));
    expect(sources.filter((s) => s.kind === "project").every((s) => s.project === undefined)).toBe(true);
  });

  it("keeps five long projects with their updates and commits under the size the Worker accepts, and every project", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const projects = [];
    for (const n of [1, 2, 3, 4, 5]) {
      const p = await entry(me.id, { title: "P" + n, bodyMd: "é".repeat(5000), links: link("repo" + n) });
      for (let i = 0; i < 4; i++) await entry(me.id, { kind: "update", parentId: p.id, title: null, bodyMd: "ü".repeat(5000) });
      projects.push(p);
    }
    const client = { ...fakeGithubClient(), listCommits: bigCommits };
    const sources = await gatherSources(db, client, me.id, projects.map((p) => p.id));
    const bytes = new TextEncoder().encode(JSON.stringify({ format: "resume", target: "x".repeat(300), maxLines: 10, sources })).length;
    expect(bytes).toBeLessThanOrEqual(MAX_PORTFOLIO_JOB_BYTES);
    expect(sources.filter((s) => s.kind === "project").map((s) => s.label)).toEqual(["P1", "P2", "P3", "P4", "P5"]);
    expect(sources.length).toBeLessThanOrEqual(60);
    expect(parsePortfolioJob({ format: "resume", target: null, maxLines: 10, sources })).not.toBeNull();
  });
});

describe("runDeadlineMinutes", () => {
  it("gives a Portfolio draft its own five minute cap, not Launch Kit's", () => {
    expect(runDeadlineMinutes({ agent: "portfolio", parentRunId: null })).toBe(10);
    expect(runDeadlineMinutes({ agent: "launch_kit", parentRunId: null })).toBe(15);
  });
});

describe("maxLinesFor", () => {
  it("allows one Common App line per project, a few bullets per project, and twelve sentences of abstract", () => {
    expect([maxLinesFor("common_app", 3), maxLinesFor("resume", 2), maxLinesFor("resume", 5), maxLinesFor("science_fair", 1)]).toEqual([3, 6, 10, 12]);
  });
});

describe("startPortfolio", () => {
  it("starts running at once, hands the sources to the dispatcher and lets the run finish with a draft", async () => {
    const me = await makeUser(db);
    const a = await entry(me.id);
    const b = await entry(me.id, { title: "Robot arm", summary: "A four joint arm that follows a drawn path." });
    const dispatch = vi.fn(fakeDispatch(db));
    const { run, launch } = await startPortfolio(db, null, me.id, { format: "common_app", entryIds: [a.id, b.id, a.id], target: " Robotics programs " }, dispatch);
    expect(run.status).toBe("running");
    expect(run).toMatchObject({ agent: "portfolio", title: "Common App activities" });
    expect(run.options?.portfolio).toEqual({ format: "common_app", entryIds: [a.id, b.id], target: "Robotics programs" });

    await launch();
    const job = dispatch.mock.calls[0][1];
    expect(job).toMatchObject({ format: "common_app", target: "Robotics programs", maxLines: 2 });

    const [done] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(done.status).toBe("done");
    expect(done.usagePct).toBeGreaterThan(0);
    const events = await readEvents(db, run.id);
    const artifact = events.map((e) => e.event).find((e) => e.kind === "artifact");
    const draft = artifact && artifact.kind === "artifact" ? parseDraft(artifact.text) : null;
    expect(draft?.lines).toHaveLength(2);
    expect(draft?.lines.every((l) => l.text.length <= 150 && l.sources.length > 0)).toBe(true);
  });

  it("fails the run with a retryable error when the dispatcher throws", async () => {
    const me = await makeUser(db);
    const a = await entry(me.id);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { run, launch } = await startPortfolio(db, null, me.id, { format: "resume", entryIds: [a.id] }, async () => {
      throw new Error("worker down");
    });
    await launch();
    const [failed] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe("The draft could not start. Try again.");
  });

  it("keeps the usage of two rejected drafts on the run and does not say nothing was charged", async () => {
    const me = await makeUser(db);
    const a = await entry(me.id);
    const { run } = await startPortfolio(db, null, me.id, { format: "common_app", entryIds: [a.id] }, async () => undefined);
    const sources = await gatherSources(db, null, me.id, [a.id]);
    const invalid = JSON.stringify({ lines: [{ text: "Built a timer used by 900 people.", sources: ["S1"] }] });
    await runPortfolioJob(
      { format: "common_app", target: null, sources, maxLines: 1 },
      {
        complete: async () => {
          await recordRequest(db, { runId: run.id, role: "write_formal", model: "m", usagePct: 0.02, tokens: { in: 1000, out: 100, cacheRead: 0, cacheWrite: 0 } });
          return invalid;
        },
        emit: async (events) => void (await ingestEvents(db, run.id, events)),
      },
    );
    const [failed] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(failed.status).toBe("failed");
    expect(failed.usagePct).toBeCloseTo(0.04);
    expect(failed.error).not.toContain("Nothing was charged");
    expect(failed.error).toContain("still count toward your usage");
  });

  it("clips a long commit message so the whole job still passes the Worker's parser", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const project = await entry(me.id, { links: [{ label: "Code", url: "https://github.com/" + FAKE_ACCOUNT + "/study-timer" }] });
    const client = { ...fakeGithubClient(), listCommits: async () => [{ sha: "abcdef123456", message: "x".repeat(3000), date: "2026-11-03T10:00:00Z", url: "https://github.com/" + FAKE_ACCOUNT + "/study-timer/commit/abcdef1" }] };
    const sources = await gatherSources(db, client, me.id, [project.id]);
    const commit = sources.find((s) => s.kind === "commit")!;
    expect(commit.text.length).toBeLessThanOrEqual(3000);
    expect(parsePortfolioJob({ format: "resume", target: null, maxLines: 3, sources })).not.toBeNull();
  });

  it("waits in the queue while another member has used the shared pool, then starts when it clears", async () => {
    const other = await makeUser(db);
    const busy = await createRun(db, other.id, { agent: "ship_it", prompt: "a study timer that roasts you" });
    await db.update(agentRuns).set({ status: "running", startedAt: new Date() }).where(eq(agentRuns.id, busy.id));
    await recordRequest(db, { runId: busy.id, role: "build", model: "m", usagePct: 16.5, tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 } });

    const me = await makeUser(db);
    const a = await entry(me.id);
    const dispatch = vi.fn(fakeDispatch(db));
    const { run, launch } = await startPortfolio(db, null, me.id, { format: "common_app", entryIds: [a.id] }, dispatch);
    expect(run.status).toBe("queued");
    await launch();
    expect(dispatch).not.toHaveBeenCalled();

    expect(await resumeQueuedPortfolios(db, null, dispatch)).toEqual({ started: 0 });
    expect((await getRun(db, me.id, run.id))?.status).toBe("queued");

    const later = new Date(Date.now() + 6 * 60 * 60 * 1000);
    expect(await resumeQueuedPortfolios(db, null, dispatch, later)).toEqual({ started: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect((await getRun(db, me.id, run.id))?.status).toBe("done");
    expect(await resumeQueuedPortfolios(db, null, dispatch, later)).toEqual({ started: 0 });
  });

  it("fails a resumed run with a plain message when its project is gone, and skips runs that were stopped", async () => {
    const me = await makeUser(db);
    const a = await entry(me.id);
    const other = await entry(me.id, { title: "Other" });
    const first = await createRun(db, me.id, { agent: "portfolio", prompt: "Resume bullets", options: { portfolio: { format: "resume", entryIds: [a.id], target: null } } });
    const second = await createRun(db, me.id, { agent: "portfolio", prompt: "Resume bullets", options: { portfolio: { format: "resume", entryIds: [other.id], target: null } } });
    await db.update(agentRuns).set({ status: "cancelled" }).where(eq(agentRuns.id, second.id));
    await db.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, a.id));
    const dispatch = vi.fn();
    expect(await resumeQueuedPortfolios(db, null, dispatch)).toEqual({ started: 1 });
    expect(dispatch).not.toHaveBeenCalled();
    const [failed] = await db.select().from(agentRuns).where(eq(agentRuns.id, first.id));
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("not found") });
  });

  it("asks GitHub for nothing when the start is refused, and only in launch otherwise", async () => {
    const me = await makeUser(db);
    await saveConnection(db, me.id, { installationId: 1, accountLogin: FAKE_ACCOUNT });
    const project = await entry(me.id, { links: [{ label: "Code", url: "https://github.com/" + FAKE_ACCOUNT + "/study-timer" }] });
    for (const n of [1, 2]) await createRun(db, me.id, { agent: "ship_it", prompt: "a study timer " + n });
    const listRepos = vi.fn(async () => []);
    const client = { ...fakeGithubClient(), listRepos };
    await expect(startPortfolio(db, client, me.id, { format: "resume", entryIds: [project.id] }, vi.fn())).rejects.toThrow("two builds");
    expect(listRepos).not.toHaveBeenCalled();

    const other = await makeUser(db);
    await saveConnection(db, other.id, { installationId: 2, accountLogin: FAKE_ACCOUNT });
    const mine = await entry(other.id);
    const { launch } = await startPortfolio(db, client, other.id, { format: "resume", entryIds: [mine.id] }, vi.fn(fakeDispatch(db)));
    expect(listRepos).not.toHaveBeenCalled();
    await launch();
    expect(listRepos).toHaveBeenCalledTimes(1);
  });

  it("refuses a bad format, no projects, too many projects, a long target and other people's projects, without creating a run", async () => {
    const me = await makeUser(db);
    const other = await makeUser(db);
    const mine = await entry(me.id);
    const theirs = await entry(other.id);
    const many = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => entry(me.id, { title: "P" + n })));
    const never = vi.fn();
    await expect(startPortfolio(db, null, me.id, { format: "cv", entryIds: [mine.id] }, never)).rejects.toThrow("Choose a format");
    await expect(startPortfolio(db, null, me.id, { format: "resume", entryIds: [] }, never)).rejects.toThrow("at least one");
    await expect(startPortfolio(db, null, me.id, { format: "resume", entryIds: many.map((e) => e.id) }, never)).rejects.toThrow("at most 5");
    await expect(startPortfolio(db, null, me.id, { format: "resume", entryIds: [mine.id], target: "x".repeat(301) }, never)).rejects.toThrow("under 300");
    await expect(startPortfolio(db, null, me.id, { format: "resume", entryIds: [theirs.id] }, never)).rejects.toThrow("not found");
    expect(await db.select().from(agentRuns)).toEqual([]);
    expect(never).not.toHaveBeenCalled();
    expect(await db.select().from(agentEvents)).toEqual([]);
  });
});

describe("resuming a queued draft for a member who is no longer eligible", () => {
  it.each([
    ["suspended", { status: "suspended" as const }],
    ["banned", { status: "banned" as const }],
    ["asked to delete the account", { deletionRequestedAt: new Date() }],
  ])("sends nothing and fails the run when the owner is %s", async (_name, change) => {
    const me = await makeUser(db);
    const a = await entry(me.id);
    const run = await createRun(db, me.id, { agent: "portfolio", prompt: "Resume bullets", options: { portfolio: { format: "resume", entryIds: [a.id], target: null } } });
    await db.update(users).set(change).where(eq(users.id, me.id));
    const dispatch = vi.fn();
    expect(await resumeQueuedPortfolios(db, null, dispatch)).toEqual({ started: 1 });
    expect(dispatch).not.toHaveBeenCalled();
    const [failed] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("no longer active") });
    expect(failed.usagePct).toBe(0);
  });
});

describe("dispatchToRelay", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("only waits for the background function's 202, so the action can end while the draft runs", async () => {
    vi.stubEnv("URL", "https://app.example/");
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const run = { id: "11111111-1111-4111-8111-111111111111" } as AgentRun;
    const job = { format: "resume" as const, target: null, maxLines: 3, sources: [] };
    await dispatchToRelay(run, job);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://app.example/.netlify/functions/portfolio-background");
    expect(init.method).toBe("POST");
    expect(String((init.headers as Record<string, string>).authorization)).toMatch(/^Bearer v1\.run\.1111/);
    expect(JSON.parse(String(init.body))).toEqual(job);
  });

  it("fails when the background function does not accept the job", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    await expect(dispatchToRelay({ id: "r" } as AgentRun, { format: "resume", target: null, maxLines: 3, sources: [] })).rejects.toThrow("500");
  });
});
