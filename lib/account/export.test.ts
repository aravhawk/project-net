import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentRuns } from "@/lib/db/schema";
import { recordRequest } from "@/lib/agents/metering";
import { createRun, ingestEvents } from "@/lib/agents/runs";
import { buildAccountExport } from "./export";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

const NOW = new Date("2026-11-18T15:00:00Z");
const tokens = { in: 10, out: 20, cacheRead: 30, cacheWrite: 40 };

async function runWithWork(userId: string, marker: string) {
  const run = await createRun(db, userId, { agent: "ship_it", prompt: `a timer for ${marker}` }, NOW);
  await db.update(agentRuns).set({ status: "running", startedAt: NOW }).where(eq(agentRuns.id, run.id));
  await ingestEvents(db, run.id, [
    { kind: "plan", summary: `plan ${marker}`, steps: [{ id: "1", title: "Scaffold" }] },
    { kind: "file", path: "src/App.tsx", status: "new", additions: 3, deletions: 0, patch: `+export default ${marker}`, content: `export default ${marker}` },
  ]);
  await ingestEvents(db, run.id, [{ kind: "message", id: "m1", text: `said ${marker}`, done: true }]);
  await recordRequest(db, { runId: run.id, role: "build", model: "secret-model-name", usagePct: 0.01, tokens, status: 200 }, NOW);
  await recordRequest(db, { runId: run.id, role: "build", model: "secret-model-name", usagePct: null, tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, status: 502 }, NOW);
  return run;
}

describe("account export of builder agent work", () => {
  it("includes the plan, every stored event in order and the per-call records of an unpublished run", async () => {
    const [me, other] = [await makeUser(db), await makeUser(db)];
    const mine = await runWithWork(me.id, "mine");
    await runWithWork(other.id, "theirs");

    const { builderAgents } = await buildAccountExport(db, me.id, NOW);
    expect(builderAgents.runs).toHaveLength(1);
    const [run] = builderAgents.runs;
    expect(run).toMatchObject({ id: mine.id, repoUrl: null, liveUrl: null, plan: { summary: "plan mine", steps: [{ id: "1", title: "Scaffold" }] } });
    expect(run.events.map((e) => [e.seq, e.kind])).toEqual([
      [1, "plan"],
      [2, "file"],
      [3, "message"],
    ]);
    expect(run.events[1]).toMatchObject({ path: "src/App.tsx", content: "export default mine", patch: "+export default mine" });
    expect(run.events[2]).toMatchObject({ text: "said mine" });
    expect(run.modelCalls).toHaveLength(2);
    expect(run.modelCalls[0]).toMatchObject({ role: "build", usagePct: 0.01, usageReported: true, status: 200, tokens });
    expect(run.modelCalls[1]).toMatchObject({ usagePct: 0, usageReported: false, status: 502 });
  });

  it("never includes another member's runs, events or calls, or model names", async () => {
    const [me, other] = [await makeUser(db), await makeUser(db)];
    await runWithWork(me.id, "mine");
    await runWithWork(other.id, "theirs");
    const text = JSON.stringify(await buildAccountExport(db, me.id, NOW));
    expect(text).toContain("said mine");
    expect(text).not.toContain("theirs");
    expect(text).not.toContain("secret-model-name");
  });
});
