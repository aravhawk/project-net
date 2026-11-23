import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentEvents, agentRuns } from "@/lib/db/schema";
import { getPublishDraft, loadRunPage } from "./run-page";
import { createRun, ingestEvents } from "./runs";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

const NOW = new Date("2026-11-18T15:00:00Z");

async function finishedRun(userId: string, prompt = "a study timer that roasts you") {
  const run = await createRun(db, userId, { agent: "ship_it", prompt }, NOW);
  await db.update(agentRuns).set({ status: "running", startedAt: NOW }).where(eq(agentRuns.id, run.id));
  await ingestEvents(
    db,
    run.id,
    [
      { kind: "plan", steps: [{ id: "a", title: "Write the page" }] },
      { kind: "step", stepId: "a", state: "active" },
      { kind: "done", liveUrl: "https://study.pnapps.example/", summary: "A 25 minute timer that roasts you when you leave the tab." },
    ],
    NOW,
  );
  return run;
}

describe("loadRunPage", () => {
  it("folds the stored events into the view the page first paints", async () => {
    const user = await makeUser(db);
    const run = await finishedRun(user.id);
    const page = await loadRunPage(db, user.id, run.id);
    expect(page?.run.status).toBe("done");
    expect(page?.lastSeq).toBe(3);
    expect(page?.view).toMatchObject({ status: "done", result: { liveUrl: "https://study.pnapps.example/" } });
    expect(page?.view.plan?.steps).toEqual([{ id: "a", title: "Write the page", state: "done" }]);
  });

  it("still ends where a long finished run ended, when it holds more events than the page reads", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer" }, NOW);
    await db.update(agentRuns).set({ status: "done", startedAt: NOW, finishedAt: NOW }).where(eq(agentRuns.id, run.id));
    const rows = Array.from({ length: 5100 }, (_, i) => ({ runId: run.id, seq: i + 1, kind: "status" as const, payload: { verb: `Step ${i + 1}` } }));
    for (let i = 0; i < rows.length; i += 1000) await db.insert(agentEvents).values(rows.slice(i, i + 1000));
    await db.insert(agentEvents).values({ runId: run.id, seq: 5101, kind: "done", payload: { liveUrl: "https://study.pnapps.example/", summary: "Built it." } });
    const page = await loadRunPage(db, user.id, run.id);
    expect(page?.lastSeq).toBe(5101);
    expect(page?.view).toMatchObject({ status: "done", terminal: "done", result: { liveUrl: "https://study.pnapps.example/" } });
  });

  it("never returns another member's run", async () => {
    const owner = await makeUser(db);
    const other = await makeUser(db);
    const run = await finishedRun(owner.id);
    expect(await loadRunPage(db, other.id, run.id)).toBeNull();
  });

  it("names the run a change continues, and a queued run has no events yet", async () => {
    const user = await makeUser(db);
    const parent = await finishedRun(user.id);
    const edit = await createRun(db, user.id, { agent: "ship_it", prompt: "make the timer red", parentRunId: parent.id }, NOW);
    const page = await loadRunPage(db, user.id, edit.id);
    expect(page?.parent).toMatchObject({ id: parent.id });
    expect(page?.lastSeq).toBe(0);
    expect(page?.queue?.position).toBe(1);
  });
});

describe("getPublishDraft", () => {
  it("starts the project from the request, the agent's summary and the live link", async () => {
    const user = await makeUser(db);
    const run = await finishedRun(user.id);
    await db.update(agentRuns).set({ liveUrl: "https://study.pnapps.example/" }).where(eq(agentRuns.id, run.id));
    expect(await getPublishDraft(db, user.id, run.id)).toEqual({
      title: "a study timer that roasts you",
      summary: "A 25 minute timer that roasts you when you leave the tab.",
      links: [{ label: "Live app", url: "https://study.pnapps.example/" }],
      postedAs: null,
    });
  });

  it("keeps the name the member gave the build, also after a change, and falls back to the request when there was none", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "a timer that tracks breaks", title: "My chosen name", appSlug: "my-chosen-name" }, NOW);
    await db.update(agentRuns).set({ status: "done", finishedAt: NOW }).where(eq(agentRuns.id, run.id));
    expect((await getPublishDraft(db, user.id, run.id))?.title).toBe("My chosen name");

    const edit = await createRun(db, user.id, { agent: "ship_it", prompt: "make it red", parentRunId: run.id, title: run.title ?? undefined }, NOW);
    await db.update(agentRuns).set({ status: "done", finishedAt: NOW }).where(eq(agentRuns.id, edit.id));
    expect((await getPublishDraft(db, user.id, edit.id))?.title).toBe("My chosen name");

    const unnamed = await finishedRun(user.id, "a habit tracker");
    expect(unnamed.title).toBeNull();
    const unnamedEdit = await createRun(db, user.id, { agent: "ship_it", prompt: "make it blue", parentRunId: unnamed.id, title: unnamed.title ?? undefined }, NOW);
    await db.update(agentRuns).set({ status: "done", finishedAt: NOW }).where(eq(agentRuns.id, unnamedEdit.id));
    expect((await getPublishDraft(db, user.id, unnamedEdit.id))?.title).toBe("make it blue");
  });

  it("keeps a name that is the same text as the request, through an edit", async () => {
    const user = await makeUser(db);
    const run = await createRun(db, user.id, { agent: "ship_it", prompt: "Study timer", title: "Study timer", appSlug: "study-timer" }, NOW);
    expect(run.title).toBe("Study timer");
    await db.update(agentRuns).set({ status: "done", finishedAt: NOW }).where(eq(agentRuns.id, run.id));
    const edit = await createRun(db, user.id, { agent: "ship_it", prompt: "Make the timer red", parentRunId: run.id, title: run.title ?? undefined }, NOW);
    await db.update(agentRuns).set({ status: "done", finishedAt: NOW }).where(eq(agentRuns.id, edit.id));
    expect((await getPublishDraft(db, user.id, edit.id))?.title).toBe("Study timer");
  });

  it("leaves out links that are not https, cuts long titles and refuses unfinished or foreign runs", async () => {
    const user = await makeUser(db);
    const run = await finishedRun(user.id, "x".repeat(200) + " end");
    await db.update(agentRuns).set({ liveUrl: "/api/agents/dev-preview/abc/" }).where(eq(agentRuns.id, run.id));
    const draft = await getPublishDraft(db, user.id, run.id);
    expect(draft?.links).toEqual([]);
    expect(draft?.title.length).toBeLessThanOrEqual(120);
    expect(draft?.title.endsWith("...")).toBe(true);

    const queued = await createRun(db, user.id, { agent: "ship_it", prompt: "still waiting" }, NOW);
    expect(await getPublishDraft(db, user.id, queued.id)).toBeNull();
    const other = await makeUser(db);
    expect(await getPublishDraft(db, other.id, run.id)).toBeNull();
  });
});
