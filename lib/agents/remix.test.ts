import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db";
import { agentRuns, appSlugs, blocks, entries, notifications, remixes, spaces, users } from "@/lib/db/schema";

vi.mock("@/lib/identity/screening", () => ({ screenText: () => ({ severity: "clean", matches: [] }) }));

import { createEntry, deleteEntry } from "@/lib/entries/service";
import { listNotifications } from "@/lib/notifications/queries";
import { runDigest } from "@/lib/notifications/digest";
import { REMIX_TREE_LIMIT, buildRemixTree, findRemixSource, linkRunToEntry, loadRemixOrigin, loadRemixTree, loadRemixTreePage, startRemix } from "./remix";
import { getPublishDraft, loadRunPage } from "./run-page";
import { buildRunnerConfig } from "./runner-launch";
import type { SandboxProvider } from "./sandbox/types";
import { createRun } from "./runs";

let db: Db;
let spaceId: string;
type Member = { id: string; role: "member" };

async function mkUser(handle: string): Promise<Member> {
  const [u] = await db.insert(users).values({ email: `${handle}@example.com`, handle, legalName: handle.toUpperCase(), status: "active", role: "member" }).returning({ id: users.id });
  return { id: u.id, role: "member" };
}

async function doneRun(user: Member, over: Partial<typeof agentRuns.$inferInsert> = {}) {
  const [run] = await db
    .insert(agentRuns)
    .values({ userId: user.id, agent: "ship_it", prompt: "a tide table", status: "done", appSlug: `app-${Math.random().toString(36).slice(2, 8)}`, liveUrl: "https://app.example/", finishedAt: new Date(), ...over })
    .returning();
  return run;
}

const project = (over: Record<string, unknown> = {}) => ({ kind: "project", spaceId, title: "Tide table", summary: "A small tide predictor.", projectStatus: "building", body: "", ...over });

async function publish(user: Member, runId: string, title = "Tide table") {
  const { id } = await createEntry(db, user, project({ title, agentRunId: runId }));
  return id;
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

beforeEach(async () => {
  const res = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = (res.rows as { tablename: string }[]).map((r) => `"${r.tablename}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} restart identity cascade`));
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning({ id: spaces.id });
  spaceId = s.id;
});

describe("buildRemixTree", () => {
  it("nests remixes under the project they came from, in the order given", () => {
    const edges = [
      { entryId: "a", parentEntryId: "root" },
      { entryId: "b", parentEntryId: "root" },
      { entryId: "c", parentEntryId: "a" },
    ];
    expect(buildRemixTree("root", edges, new Set(["a", "b", "c"]))).toEqual([{ id: "a", children: [{ id: "c", children: [] }] }, { id: "b", children: [] }]);
  });

  it("leaves out a remix that is not shown and moves its remixes up", () => {
    const edges = [
      { entryId: "a", parentEntryId: "root" },
      { entryId: "c", parentEntryId: "a" },
    ];
    expect(buildRemixTree("root", edges, new Set(["c"]))).toEqual([{ id: "c", children: [] }]);
    expect(buildRemixTree("root", edges, new Set())).toEqual([]);
  });

  it("stops on a loop in the data instead of running forever", () => {
    const edges = [
      { entryId: "a", parentEntryId: "root" },
      { entryId: "b", parentEntryId: "a" },
      { entryId: "a", parentEntryId: "b" },
    ];
    expect(buildRemixTree("root", edges, new Set(["a", "b"]))).toEqual([{ id: "a", children: [{ id: "b", children: [] }] }]);
  });
});

describe("publishing a build", () => {
  it("ties the run to the project so the project offers its app", async () => {
    const ada = await mkUser("ada");
    const run = await doneRun(ada);
    const entryId = await publish(ada, run.id);
    expect((await db.select().from(agentRuns).where(eq(agentRuns.id, run.id)))[0].entryId).toBe(entryId);
    expect(await findRemixSource(db, { id: ada.id, staff: false }, entryId)).toMatchObject({ entryId, runId: run.id, liveUrl: "https://app.example/", builtWith: "ship_it" });
  });

  it("ignores a run that is not the member's or not finished, and refuses to post a build twice", async () => {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const others = await doneRun(grace);
    const running = await doneRun(ada, { status: "running" });
    const first = await doneRun(ada);
    const adaFirst = await publish(ada, first.id);
    await publish(ada, others.id, "From someone else's run");
    await publish(ada, running.id, "From a run that is still going");
    await expect(createEntry(db, ada, project({ title: "Same build, second project", agentRunId: first.id }))).rejects.toThrow("already posted");
    const rows = await db.select().from(agentRuns);
    expect(rows.find((r) => r.id === others.id)?.entryId).toBeNull();
    expect(rows.find((r) => r.id === running.id)?.entryId).toBeNull();
    expect(rows.find((r) => r.id === first.id)?.entryId).toBe(adaFirst);
    expect(await db.select().from(entries).where(eq(entries.title, "Same build, second project"))).toEqual([]);
  });

  it("offers no app for a project written by hand, a deleted project or one the viewer blocked", async () => {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const byHand = (await createEntry(db, ada, project({ title: "Written by hand" }))).id;
    expect(await findRemixSource(db, { id: grace.id, staff: false }, byHand)).toBeNull();
    const built = await publish(ada, (await doneRun(ada)).id);
    expect(await findRemixSource(db, { id: grace.id, staff: false }, built)).not.toBeNull();
    await db.insert(blocks).values({ userId: grace.id, blockedId: ada.id });
    expect(await findRemixSource(db, { id: grace.id, staff: false }, built)).toBeNull();
    await db.delete(blocks);
    await deleteEntry(db, ada, built);
    expect(await findRemixSource(db, { id: grace.id, staff: false }, built)).toBeNull();
  });

  it("offers no app whose deletion has started, so a copy cannot start from source that is about to go (#3)", async () => {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const run = await doneRun(ada);
    const built = await publish(ada, run.id);
    expect(await findRemixSource(db, { id: grace.id, staff: false }, built)).not.toBeNull();
    await db.update(agentRuns).set({ deletingAt: new Date() }).where(eq(agentRuns.id, run.id));
    expect(await findRemixSource(db, { id: grace.id, staff: false }, built)).toBeNull();
  });
});

describe("remixing", () => {
  async function original() {
    const ada = await mkUser("ada");
    const run = await doneRun(ada);
    return { ada, run, entryId: await publish(ada, run.id, "Tide table") };
  }

  it("starts a remix run from the app's finished run, as the remixer's own run", async () => {
    const { run, entryId } = await original();
    const grace = await mkUser("grace");
    const remix = await startRemix(db, { id: grace.id, staff: false }, { entryId, prompt: "make it purple" });
    expect(remix).toMatchObject({ userId: grace.id, agent: "remix", parentRunId: run.id, status: "queued", entryId: null });
  });

  it("refuses a project with no app", async () => {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const byHand = (await createEntry(db, ada, project())).id;
    await expect(startRemix(db, { id: grace.id, staff: false }, { entryId: byHand, prompt: "make it purple" })).rejects.toThrow("no app to remix");
  });

  it("records a published remix one level deeper, credits the original and tells its author", async () => {
    const { ada, run, entryId } = await original();
    const grace = await mkUser("grace");
    const remixRun = await doneRun(grace, { agent: "remix", parentRunId: run.id });
    const remixId = await publish(grace, remixRun.id, "Purple tide table");
    expect(await db.select().from(remixes)).toEqual([expect.objectContaining({ entryId: remixId, parentEntryId: entryId, runId: remixRun.id, depth: 1 })]);
    const [note] = await db.select().from(notifications).where(eq(notifications.userId, ada.id));
    expect(note).toMatchObject({ type: "remix", actorId: grace.id, entryId: remixId });

    const origin = await loadRemixOrigin(db, { id: grace.id, staff: false }, remixId);
    expect(origin?.parent).toMatchObject({ id: entryId, title: "Tide table", author: { id: ada.id } });
    expect(await loadRemixOrigin(db, { id: grace.id, staff: false }, entryId)).toBeNull();

    const linus = await mkUser("linus");
    const second = await doneRun(linus, { agent: "remix", parentRunId: remixRun.id });
    const secondId = await publish(linus, second.id, "Teal tide table");
    expect((await db.select().from(remixes).where(eq(remixes.entryId, secondId)))[0]).toMatchObject({ parentEntryId: remixId, depth: 2 });
  });

  it("does not notify a member about their own remix or a member who blocked them", async () => {
    const { ada, run } = await original();
    const own = await doneRun(ada, { agent: "remix", parentRunId: run.id });
    await publish(ada, own.id, "My own remix");
    const grace = await mkUser("grace");
    await db.insert(blocks).values({ userId: ada.id, blockedId: grace.id });
    const theirs = await doneRun(grace, { agent: "remix", parentRunId: run.id });
    await publish(grace, theirs.id, "Remix by someone blocked");
    expect(await db.select().from(notifications).where(eq(notifications.userId, ada.id))).toEqual([]);
    expect(await db.select().from(remixes)).toHaveLength(2);
  });

  it("says the original is gone once it is deleted or hidden", async () => {
    const { ada, run, entryId } = await original();
    const grace = await mkUser("grace");
    const remixId = await publish(grace, (await doneRun(grace, { agent: "remix", parentRunId: run.id })).id, "Purple tide table");
    await deleteEntry(db, ada, entryId);
    expect(await loadRemixOrigin(db, { id: grace.id, staff: false }, remixId)).toEqual({ parent: null });
  });

  it("lists remixes of any depth in tree order and leaves out the ones the viewer cannot see", async () => {
    const { run, entryId } = await original();
    const grace = await mkUser("grace");
    const linus = await mkUser("linus");
    const hopper = await mkUser("hopper");
    const graceRun = await doneRun(grace, { agent: "remix", parentRunId: run.id });
    const graceId = await publish(grace, graceRun.id, "Purple tide table");
    const linusId = await publish(linus, (await doneRun(linus, { agent: "remix", parentRunId: graceRun.id })).id, "Teal tide table");
    const hopperId = await publish(hopper, (await doneRun(hopper, { agent: "remix", parentRunId: run.id })).id, "Tide table, big buttons");

    const viewer = { id: hopper.id, staff: false };
    const all = await loadRemixTree(db, viewer, entryId);
    expect(all.map((i) => [i.id, i.depth])).toEqual([[graceId, 1], [linusId, 2], [hopperId, 1]]);
    expect(all[0].author.legalName).toBe("GRACE");

    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, graceId));
    expect((await loadRemixTree(db, viewer, entryId)).map((i) => [i.id, i.depth])).toEqual([[linusId, 1], [hopperId, 1]]);
    expect(await loadRemixTree(db, viewer, hopperId)).toEqual([]);
  });

  it("refuses a second project from a posted remix, and allows it again once the first is deleted", async () => {
    const { run } = await original();
    const grace = await mkUser("grace");
    const remixRun = await doneRun(grace, { agent: "remix", parentRunId: run.id });
    const first = await publish(grace, remixRun.id, "Purple tide table");
    await expect(createEntry(db, grace, project({ title: "Purple again", agentRunId: remixRun.id }))).rejects.toThrow("already posted");
    expect(await db.select().from(entries).where(eq(entries.title, "Purple again"))).toEqual([]);
    const draft = await getPublishDraft(db, grace.id, remixRun.id);
    expect(draft?.postedAs).toBe(first);

    await deleteEntry(db, grace, first);
    expect((await getPublishDraft(db, grace.id, remixRun.id))?.postedAs).toBeNull();
    const second = await publish(grace, remixRun.id, "Purple, posted again");
    expect((await db.select().from(remixes).where(eq(remixes.entryId, second)))[0]).toMatchObject({ depth: 1 });
  });

  it("keeps the credit when the original's author and saved run are erased before the remix is posted", async () => {
    const { ada, run, entryId } = await original();
    const grace = await mkUser("grace");
    const remix = await startRemix(db, { id: grace.id, staff: false }, { entryId, prompt: "make it purple" });
    expect(remix.remixOfEntryId).toBe(entryId);
    await db.update(agentRuns).set({ status: "done", appSlug: "purple-abc123", finishedAt: new Date() }).where(eq(agentRuns.id, remix.id));
    await db.delete(agentRuns).where(eq(agentRuns.id, run.id));
    await deleteEntry(db, ada, entryId);
    const posted = await publish(grace, remix.id, "Purple tide table");
    expect(await db.select().from(remixes)).toEqual([expect.objectContaining({ entryId: posted, parentEntryId: entryId, depth: 1 })]);
    expect(await loadRemixOrigin(db, { id: grace.id, staff: false }, posted)).toEqual({ parent: null });
  });

  it("links a run only once even when called twice in a row", async () => {
    const { ada, run } = await original();
    const grace = await mkUser("grace");
    const remixRun = await doneRun(grace, { agent: "remix", parentRunId: run.id });
    const remixId = await publish(grace, remixRun.id, "Purple tide table");
    await expect(db.transaction((tx) => linkRunToEntry(tx, grace.id, remixRun.id, remixId))).rejects.toThrow("already posted");
    expect(await db.select().from(remixes)).toHaveLength(1);
    expect(await db.select().from(notifications).where(eq(notifications.userId, ada.id))).toHaveLength(1);
  });
});


describe("remix credit through changes", () => {
  it("keeps the credit when an unpublished remix is changed before it is posted", async () => {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const run = await doneRun(ada);
    const entryId = await publish(ada, run.id, "Tide table");
    const remixRun = await doneRun(grace, { agent: "remix", parentRunId: run.id, appSlug: "purple-abc123" });
    const firstEdit = await doneRun(grace, { agent: "ship_it", parentRunId: remixRun.id, appSlug: "purple-abc123" });
    const secondEdit = await doneRun(grace, { agent: "ship_it", parentRunId: firstEdit.id, appSlug: "purple-abc123" });

    const posted = await publish(grace, secondEdit.id, "Purple tide table");
    expect(await db.select().from(remixes)).toEqual([expect.objectContaining({ entryId: posted, parentEntryId: entryId, runId: secondEdit.id, depth: 1 })]);
    const [note] = await db.select().from(notifications).where(eq(notifications.userId, ada.id));
    expect(note).toMatchObject({ type: "remix", actorId: grace.id, entryId: posted });
    expect((await db.select().from(agentRuns).where(eq(agentRuns.id, secondEdit.id)))[0].entryId).toBe(posted);
  });

  it("keeps the credit however long the chain of changes grows", async () => {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const run = await doneRun(ada);
    const entryId = await publish(ada, run.id, "Tide table");
    let last = await doneRun(grace, { agent: "remix", parentRunId: run.id, appSlug: "purple-abc123" });
    for (let i = 0; i < 60; i++) last = await doneRun(grace, { agent: "ship_it", parentRunId: last.id, appSlug: "purple-abc123" });
    const posted = await publish(grace, last.id, "Purple tide table");
    expect(await db.select().from(remixes)).toEqual([expect.objectContaining({ entryId: posted, parentEntryId: entryId, depth: 1 })]);
  });

  it("does not credit anyone for a change to an app the member built from scratch", async () => {
    const ada = await mkUser("ada");
    const first = await doneRun(ada);
    const edit = await doneRun(ada, { parentRunId: first.id });
    await publish(ada, edit.id, "Tide table");
    expect(await db.select().from(remixes)).toEqual([]);
  });

  it("changes a remix at the remixer's own address and offers the original's title in the draft", async () => {
    vi.stubEnv("APPS_WORKER_URL", "https://apps-worker.example.workers.dev");
    vi.stubEnv("APPS_DOMAIN", "pnapps.example");
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const run = await doneRun(ada, { appSlug: "tide-aaa111" });
    await publish(ada, run.id, "Tide table");
    const remixRun = await doneRun(grace, { agent: "remix", parentRunId: run.id, appSlug: "purple-abc123" });
    await db.insert(appSlugs).values({ slug: "purple-abc123", userId: grace.id, runId: remixRun.id });
    const edit = await createRun(db, grace.id, { agent: "ship_it", prompt: "make the buttons big", parentRunId: remixRun.id });
    await db.update(agentRuns).set({ status: "done", appSlug: "purple-abc123", finishedAt: new Date() }).where(eq(agentRuns.id, edit.id));
    const draft = await getPublishDraft(db, grace.id, edit.id);
    expect(draft?.title).toBe("Tide table, remixed");
    const queued = await createRun(db, grace.id, { agent: "ship_it", prompt: "and a dark mode", parentRunId: edit.id });
    await db.update(agentRuns).set({ status: "running", startedAt: new Date() }).where(eq(agentRuns.id, queued.id));
    const config = await buildRunnerConfig(db, { run: queued, slot: 0, provider: { previewUrl: async () => null } as unknown as SandboxProvider, sandboxId: "sbx1", proxyUrl: "https://llm.example" });
    expect(config.slug).toBe("purple-abc123");
    vi.unstubAllEnvs();
  });
});

describe("the original after a remix started", () => {
  const launchEnv = () => {
    vi.stubEnv("APPS_WORKER_URL", "https://apps-worker.example.workers.dev");
    vi.stubEnv("APPS_DOMAIN", "pnapps.example");
  };
  const provider = { previewUrl: async () => null } as unknown as SandboxProvider;

  async function remixOfTide() {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const run = await doneRun(ada, { appSlug: "tide-aaa111" });
    const entryId = await publish(ada, run.id, "Tide table");
    const remix = await createRun(db, grace.id, { agent: "remix", prompt: "make it purple", parentRunId: run.id });
    return { ada, grace, run, entryId, remix };
  }

  it("shows the original's current title and address only while the remixer may still see it", async () => {
    const { ada, grace, entryId, remix } = await remixOfTide();
    await db.update(agentRuns).set({ status: "done", finishedAt: new Date() }).where(eq(agentRuns.id, remix.id));
    expect((await loadRunPage(db, grace.id, remix.id))?.remixOf).toMatchObject({ entryId, title: "Tide table", liveUrl: "https://app.example/" });
    expect((await getPublishDraft(db, grace.id, remix.id))?.title).toBe("Tide table, remixed");

    await db.update(entries).set({ title: "Renamed after the block" }).where(eq(entries.id, entryId));
    await db.insert(blocks).values({ userId: ada.id, blockedId: grace.id });
    expect((await loadRunPage(db, grace.id, remix.id))?.remixOf).toBeNull();
    expect((await getPublishDraft(db, grace.id, remix.id))?.title).not.toContain("Renamed");

    await db.delete(blocks);
    await db.insert(blocks).values({ userId: grace.id, blockedId: ada.id });
    expect((await loadRunPage(db, grace.id, remix.id))?.remixOf).toBeNull();

    await db.delete(blocks);
    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, entryId));
    expect((await loadRunPage(db, grace.id, remix.id))?.remixOf).toBeNull();
    expect((await getPublishDraft(db, grace.id, remix.id))?.title).not.toContain("Renamed");
  });

  it("does not hand a queued remix the original's source once it is hidden or blocked", async () => {
    launchEnv();
    try {
      const { ada, grace, entryId, remix } = await remixOfTide();
      await db.update(agentRuns).set({ status: "running", startedAt: new Date() }).where(eq(agentRuns.id, remix.id));
      const config = await buildRunnerConfig(db, { run: remix, slot: 0, provider, sandboxId: "sbx1", proxyUrl: "https://llm.example" });
      expect(config.source?.slug).toBe("tide-aaa111");

      await db.insert(blocks).values({ userId: ada.id, blockedId: grace.id });
      await expect(buildRunnerConfig(db, { run: remix, slot: 0, provider, sandboxId: "sbx1", proxyUrl: "https://llm.example" })).rejects.toThrow("no longer available");
      await db.delete(blocks);
      await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, entryId));
      await expect(buildRunnerConfig(db, { run: remix, slot: 0, provider, sandboxId: "sbx1", proxyUrl: "https://llm.example" })).rejects.toThrow("no longer available");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a finished remix's own files reachable after the original is hidden", async () => {
    launchEnv();
    try {
      const { ada, grace, entryId, remix } = await remixOfTide();
      await db.update(agentRuns).set({ status: "done", finishedAt: new Date() }).where(eq(agentRuns.id, remix.id));
      await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, entryId));
      await db.insert(blocks).values({ userId: ada.id, blockedId: grace.id });
      const edit = await createRun(db, grace.id, { agent: "ship_it", prompt: "make the buttons big", parentRunId: remix.id });
      await db.update(agentRuns).set({ status: "running", startedAt: new Date() }).where(eq(agentRuns.id, edit.id));
      const config = await buildRunnerConfig(db, { run: edit, slot: 0, provider, sandboxId: "sbx1", proxyUrl: "https://llm.example" });
      expect(remix.appSlug).toBeTruthy();
      expect(config.slug).toBe(remix.appSlug);
      expect(config.source?.slug).toBe(remix.appSlug);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});


describe("the remix tree", () => {
  async function chain(length: number) {
    const ada = await mkUser("ada");
    const [{ id: root }] = await db.insert(entries).values({ kind: "project", authorId: ada.id, spaceId, title: "Root", bodyMd: "", bodyHtml: "" }).returning({ id: entries.id });
    let parent = root;
    const ids: string[] = [];
    for (let i = 0; i < length; i++) {
      const [{ id }] = await db.insert(entries).values({ kind: "project", authorId: ada.id, spaceId, title: `Remix ${i + 1}`, bodyMd: "", bodyHtml: "" }).returning({ id: entries.id });
      await db.insert(remixes).values({ entryId: id, parentEntryId: parent, depth: i + 1 });
      ids.push(id);
      parent = id;
    }
    return { ada, root, ids };
  }

  it("lists every generation instead of stopping at a fixed depth", async () => {
    const { ada, root, ids } = await chain(12);
    const page = await loadRemixTreePage(db, { id: ada.id, staff: false }, root);
    expect(page.items.map((i) => i.id)).toEqual(ids);
    expect(page.items.at(-1)?.depth).toBe(12);
    expect(page.more).toBe(false);
  });

  it("stops on a loop in the data", async () => {
    const { ada, root, ids } = await chain(2);
    await db.insert(remixes).values({ entryId: root, parentEntryId: ids[1], depth: 3 });
    const page = await loadRemixTreePage(db, { id: ada.id, staff: false }, root);
    expect(page.items.map((i) => i.id)).toEqual(ids);
  });

  it("says when there are more remixes than it lists, and does not let hidden ones take the place of visible ones", async () => {
    const ada = await mkUser("ada");
    const [{ id: root }] = await db.insert(entries).values({ kind: "project", authorId: ada.id, spaceId, title: "Root", bodyMd: "", bodyHtml: "" }).returning({ id: entries.id });
    const kids = await db
      .insert(entries)
      .values(Array.from({ length: REMIX_TREE_LIMIT + 5 }, (_, i) => ({ kind: "project" as const, authorId: ada.id, spaceId, title: `Remix ${i}`, bodyMd: "", bodyHtml: "" })))
      .returning({ id: entries.id });
    await db.insert(remixes).values(kids.map((k) => ({ entryId: k.id, parentEntryId: root, depth: 1 })));
    const viewer = { id: (await mkUser("grace")).id, staff: false };
    const full = await loadRemixTreePage(db, viewer, root);
    expect(full.items).toHaveLength(REMIX_TREE_LIMIT);
    expect(full.more).toBe(true);

    await db.update(entries).set({ hiddenAt: new Date() }).where(inArray(entries.id, kids.slice(0, 50).map((k) => k.id)));
    const rest = await loadRemixTreePage(db, viewer, root);
    expect(rest.items).toHaveLength(55);
    expect(rest.more).toBe(false);
  });
});

describe("remix notifications", () => {
  it("stop showing the remix once its author is leaving or the pair is blocked, in the list and the digest", async () => {
    const ada = await mkUser("ada");
    const grace = await mkUser("grace");
    const run = await doneRun(ada);
    await publish(ada, run.id, "Tide table");
    const remixRun = await doneRun(grace, { agent: "remix", parentRunId: run.id });
    await publish(grace, remixRun.id, "Purple tide table");
    const sent: string[] = [];
    const mailer = async (m: { text: string }) => void sent.push(m.text);
    const titles = async () => JSON.stringify((await listNotifications(db, ada.id)).items);

    expect(await titles()).toContain("Purple tide table");

    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, grace.id));
    expect(await titles()).not.toContain("Purple tide table");
    await runDigest(db, mailer);
    expect(sent.join("\n")).not.toContain("Purple tide table");

    await db.update(users).set({ deletionRequestedAt: null }).where(eq(users.id, grace.id));
    expect(await titles()).toContain("Purple tide table");
    await db.insert(blocks).values({ userId: ada.id, blockedId: grace.id });
    expect(await titles()).not.toContain("Purple tide table");
  });
});
