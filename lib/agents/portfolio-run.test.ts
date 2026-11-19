import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentEvents, agentRuns, entries, spaces } from "@/lib/db/schema";
import { fakeGithubClient, FAKE_ACCOUNT } from "@/lib/github/fake";
import { saveConnection } from "./launch-kit";
import { parseDraft } from "./portfolio";
import { fakeDispatch, gatherSources, listPortfolioEntries, maxLinesFor, startPortfolio } from "./portfolio-run";
import { readEvents } from "./runs";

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
    expect(failed.error).toContain("Nothing was charged");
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
