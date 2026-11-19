import "server-only";
import type { DbOrTx } from "@/lib/db";
import type { AgentRun } from "@/lib/db/schema";
import type { StoredAgentEvent } from "./events";
import { foldStoredEvents, type RunView } from "./run-view";
import { and, desc, eq, isNull } from "drizzle-orm";
import { agentEvents, agentRuns, entries } from "@/lib/db/schema";
import { LIMITS } from "@/lib/entries/limits";
import { getQueueInfo, getRun, readEvents, type QueueInfo } from "./runs";

const PAGE = 500;
const MAX_EVENTS = 5000;

/** The project a remix run copies: its page, its name and where the original runs. */
export type RemixOfData = { entryId: string; title: string | null; liveUrl: string | null };

export type RunPageData = {
  run: AgentRun;
  parent: Pick<AgentRun, "id" | "title" | "prompt" | "liveUrl"> | null;
  remixOf: RemixOfData | null;
  view: RunView;
  lastSeq: number;
  queue: QueueInfo | null;
};

/** One of the member's runs with its stored events folded into the view the run page first paints. Null for anyone else's run. */
export async function loadRunPage(db: DbOrTx, userId: string, runId: string): Promise<RunPageData | null> {
  const run = await getRun(db, userId, runId);
  if (!run) return null;
  const events: StoredAgentEvent[] = [];
  let after = 0;
  while (events.length < MAX_EVENTS) {
    const page = await readEvents(db, run.id, after, PAGE);
    events.push(...page);
    if (page.length < PAGE) break;
    after = page[page.length - 1].seq;
  }
  // A remix's parent run belongs to another member, so it is described by the project it was published as, never by the run.
  const remix = run.agent === "remix";
  const parent = run.parentRunId && !remix ? await getRun(db, userId, run.parentRunId) : null;
  const [origin] =
    run.parentRunId && remix
      ? await db
          .select({ entryId: entries.id, title: entries.title, liveUrl: agentRuns.liveUrl })
          .from(agentRuns)
          .innerJoin(entries, eq(entries.id, agentRuns.entryId))
          .where(and(eq(agentRuns.id, run.parentRunId), isNull(entries.deletedAt)))
      : [];
  return {
    run,
    parent: parent && { id: parent.id, title: parent.title, prompt: parent.prompt, liveUrl: parent.liveUrl },
    remixOf: origin ?? null,
    view: foldStoredEvents(events),
    lastSeq: events.length ? events[events.length - 1].seq : 0,
    queue: await getQueueInfo(db, run),
  };
}

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 3);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2))}...`;
};

/** What the project composer starts with for a finished build: the request as the title (a remix is named after its original), the agent's own summary, and the live link. */
export async function getPublishDraft(db: DbOrTx, userId: string, runId: string) {
  const run = await getRun(db, userId, runId);
  if (!run || run.status !== "done") return null;
  const [done] = await db
    .select({ payload: agentEvents.payload })
    .from(agentEvents)
    .where(and(eq(agentEvents.runId, run.id), eq(agentEvents.kind, "done")))
    .orderBy(desc(agentEvents.seq))
    .limit(1);
  const summary = typeof done?.payload.summary === "string" ? done.payload.summary : run.prompt;
  let title = clip(run.prompt, LIMITS.title);
  if (run.agent === "remix" && run.parentRunId) {
    const [origin] = await db
      .select({ title: entries.title })
      .from(agentRuns)
      .innerJoin(entries, eq(entries.id, agentRuns.entryId))
      .where(eq(agentRuns.id, run.parentRunId));
    if (origin?.title) title = clip(`${origin.title}, remixed`, LIMITS.title);
  }
  const links = [
    { label: "Live app", url: run.liveUrl },
    { label: "Source", url: run.repoUrl },
  ].filter((l): l is { label: string; url: string } => Boolean(l.url?.startsWith("https://")));
  return { title, summary: clip(summary, LIMITS.projectSummary), links };
}
