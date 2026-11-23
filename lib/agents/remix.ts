import "server-only";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentRuns, entries, remixes, type AgentRun } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { hydrateEntryCards } from "@/lib/entries/cards";
import { isBlockedEitherWay } from "@/lib/entries/mentions";
import { visibleEntries, type FeedViewer } from "@/lib/feed/queries";
import { notify } from "@/lib/notify";
import type { MemberRef } from "@/components/member/member-name";
import { createRun, type NewRun } from "./runs";

/** A published project whose app anyone can remix: the project, who made it, and the finished run that holds its saved source. */
export type RemixSource = {
  entryId: string;
  title: string | null;
  authorId: string;
  runId: string;
  liveUrl: string | null;
  builtWith: "ship_it" | "remix";
};

/**
 * The app behind a project the viewer can see, or null when the project has none (written by hand, or the build was
 * never published from a run) or is gone. The newest finished run wins, so a remix starts from the app as it is now.
 */
export async function findRemixSource(db: DbOrTx, viewer: FeedViewer, entryId: string): Promise<RemixSource | null> {
  const [row] = await db
    .select({ entryId: entries.id, title: entries.title, authorId: entries.authorId })
    .from(entries)
    .where(and(eq(entries.id, entryId), eq(entries.kind, "project"), visibleEntries(viewer)))
    .limit(1);
  if (!row) return null;
  const [run] = await db
    .select({ id: agentRuns.id, agent: agentRuns.agent, liveUrl: agentRuns.liveUrl })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.entryId, entryId),
        eq(agentRuns.userId, row.authorId),
        eq(agentRuns.status, "done"),
        isNotNull(agentRuns.appSlug),
        isNull(agentRuns.deletingAt),
        inArray(agentRuns.agent, ["ship_it", "remix"]),
      ),
    )
    .orderBy(desc(agentRuns.finishedAt))
    .limit(1);
  if (!run) return null;
  return { ...row, runId: run.id, liveUrl: run.liveUrl, builtWith: run.agent === "remix" ? "remix" : "ship_it" };
}

/**
 * The project a remix run copies, as its remixer may see it right now: the same visibility rule as `findRemixSource`, so a
 * project that was hidden or deleted, or whose author blocked the remixer (or the other way round) since the remix was
 * started, reads as gone. Null then, and for a run that is not a remix of a published project.
 */
export async function findRemixOrigin(db: DbOrTx, remixerId: string, parentRunId: string): Promise<{ entryId: string; title: string | null; liveUrl: string | null } | null> {
  const [row] = await db
    .select({ entryId: entries.id, title: entries.title, liveUrl: agentRuns.liveUrl })
    .from(agentRuns)
    .innerJoin(entries, eq(entries.id, agentRuns.entryId))
    .where(and(eq(agentRuns.id, parentRunId), isNull(agentRuns.deletingAt), visibleEntries({ id: remixerId, staff: false })))
    .limit(1);
  return row ?? null;
}

/**
 * The remix run a build descends from: the run itself when it is a remix, or the remix that a chain of changes
 * (`ship_it` runs continuing the member's own app) started from. Null for a build that is not a remix.
 */
export async function findRemixRoot(db: DbOrTx, run: AgentRun): Promise<AgentRun | null> {
  let current = run;
  const seen = new Set<string>();
  while (!seen.has(current.id)) {
    if (current.agent === "remix") return current;
    if (!current.parentRunId) return null;
    seen.add(current.id);
    const [parent] = await db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.id, current.parentRunId), eq(agentRuns.userId, run.userId)))
      .limit(1);
    if (!parent) return null;
    current = parent;
  }
  return null;
}

/** Starts a remix of a project's app for a member. It queues like any run and gets an address of its own. */
export async function startRemix(db: Db, viewer: FeedViewer, input: { entryId: string; prompt: string } & Pick<NewRun, "offPeak" | "appSlug" | "title">): Promise<AgentRun> {
  const source = await findRemixSource(db, viewer, input.entryId);
  if (!source) throw new UserError("This project has no app to remix.", "invalid");
  return createRun(db, viewer.id, { agent: "remix", prompt: input.prompt, parentRunId: source.runId, remixOfEntryId: source.entryId, offPeak: input.offPeak, appSlug: input.appSlug, title: input.title });
}

/**
 * Publishing a finished run as a project ties the two together: the run now belongs to the project (so the project's page
 * can offer the app and Remix), and a remix is recorded under the project it came from, one level deeper, with a
 * notification for that project's author. Does nothing for a run that is not the member's or is not finished. A build that is
 * already posted as a project cannot be posted again (a second project would carry no credit), so that is refused. A change made
 * to an unpublished remix before it is posted still counts as that remix, so the credit survives any number of edits.
 */
export async function linkRunToEntry(tx: DbOrTx, actorId: string, runId: string, entryId: string): Promise<void> {
  const [run] = await tx
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, actorId), eq(agentRuns.status, "done"), inArray(agentRuns.agent, ["ship_it", "remix"])))
    .limit(1);
  if (!run) return;
  const alreadyPosted = new UserError("This build is already posted as a project.", "invalid");
  if (run.entryId) {
    // A project that was deleted frees its build to be posted again.
    const [live] = await tx.select({ id: entries.id }).from(entries).where(and(eq(entries.id, run.entryId), isNull(entries.deletedAt))).limit(1);
    if (live) throw alreadyPosted;
  }
  const claimed = await tx
    .update(agentRuns)
    .set({ entryId })
    .where(and(eq(agentRuns.id, run.id), run.entryId ? eq(agentRuns.entryId, run.entryId) : isNull(agentRuns.entryId)))
    .returning({ id: agentRuns.id });
  if (claimed.length === 0) throw alreadyPosted;
  const root = await findRemixRoot(tx, run);
  if (!root) return;

  let sourceEntryId = root.remixOfEntryId;
  if (!sourceEntryId && root.parentRunId) {
    const [source] = await tx.select({ entryId: agentRuns.entryId }).from(agentRuns).where(eq(agentRuns.id, root.parentRunId));
    sourceEntryId = source?.entryId ?? null;
  }
  if (!sourceEntryId) return;
  const [above] = await tx.select({ depth: remixes.depth }).from(remixes).where(eq(remixes.entryId, sourceEntryId));
  await tx
    .insert(remixes)
    .values({ entryId, parentEntryId: sourceEntryId, runId: run.id, depth: (above?.depth ?? 0) + 1 })
    .onConflictDoNothing();

  const [parent] = await tx.select({ authorId: entries.authorId }).from(entries).where(eq(entries.id, sourceEntryId));
  if (!parent || parent.authorId === actorId || (await isBlockedEitherWay(tx, parent.authorId, actorId))) return;
  await notify(tx, { userId: parent.authorId, type: "remix", actorId, entryId });
}

export type RemixOrigin = { parent: { id: string; title: string | null; author: MemberRef } | null };

/**
 * What a remix came from, for the credit line. Null for a project that is not a remix; `parent` is null when the original
 * was deleted, hidden or is not visible to this viewer, which the page says plainly instead of leaving a gap.
 */
export async function loadRemixOrigin(db: DbOrTx, viewer: FeedViewer, entryId: string): Promise<RemixOrigin | null> {
  const [row] = await db.select({ parentEntryId: remixes.parentEntryId }).from(remixes).where(eq(remixes.entryId, entryId));
  if (!row) return null;
  const [visible] = await db.select({ id: entries.id }).from(entries).where(and(eq(entries.id, row.parentEntryId), visibleEntries(viewer))).limit(1);
  if (!visible) return { parent: null };
  const [card] = await hydrateEntryCards(db, [visible.id], viewer.id);
  return { parent: card ? { id: card.id, title: card.title, author: card.author } : null };
}

export type RemixEdge = { entryId: string; parentEntryId: string };
export type RemixNode = { id: string; children: RemixNode[] };

/**
 * Arranges remix rows into a tree under `rootId`. A remix the viewer cannot see (deleted, hidden, blocked) is left out and
 * its own remixes move up to the nearest remix that is shown, so one missing link does not hide the branch below it.
 */
export function buildRemixTree(rootId: string, edges: RemixEdge[], shown: ReadonlySet<string>): RemixNode[] {
  const byParent = new Map<string, string[]>();
  for (const e of edges) byParent.set(e.parentEntryId, [...(byParent.get(e.parentEntryId) ?? []), e.entryId]);
  const walk = (parentId: string, seen: Set<string>): RemixNode[] =>
    (byParent.get(parentId) ?? []).flatMap((id) => {
      if (seen.has(id)) return [];
      const next = new Set(seen).add(id);
      return shown.has(id) ? [{ id, children: walk(id, next) }] : walk(id, next);
    });
  return walk(rootId, new Set([rootId]));
}

/** The most projects the tree lists; more than this and the page says so instead of stopping silently. */
export const REMIX_TREE_LIMIT = 100;
/** The most remix rows read to build the tree, before visibility is applied. */
const TREE_ROWS = 2000;

export type RemixTreeItem = { id: string; title: string | null; author: MemberRef; publishedAt: Date; depth: number };
export type RemixTreePage = { items: RemixTreeItem[]; more: boolean };

/**
 * The projects remixed from this one, any number of levels down, as a flat list in tree order with each one's depth (1 for a
 * direct remix). Walks every level, leaving out a link that would loop back. `more` is true when the tree is larger than
 * what is listed (`REMIX_TREE_LIMIT` visible projects, read from at most `TREE_ROWS` rows).
 */
export async function loadRemixTreePage(db: DbOrTx, viewer: FeedViewer, rootId: string): Promise<RemixTreePage> {
  const result = await db.execute<{ entry_id: string; parent_entry_id: string }>(sql`
    with recursive tree as (
      select entry_id, parent_entry_id, created_at, array[parent_entry_id, entry_id] as path from remixes where parent_entry_id = ${rootId}
      union all
      select r.entry_id, r.parent_entry_id, r.created_at, t.path || r.entry_id from remixes r join tree t on r.parent_entry_id = t.entry_id where not r.entry_id = any(t.path)
    )
    select entry_id, parent_entry_id from tree order by created_at, entry_id limit ${TREE_ROWS + 1}
  `);
  if (result.rows.length === 0) return { items: [], more: false };
  const truncated = result.rows.length > TREE_ROWS;
  const edges = result.rows.slice(0, TREE_ROWS).map((r) => ({ entryId: r.entry_id, parentEntryId: r.parent_entry_id }));
  const visible = await db.select({ id: entries.id }).from(entries).where(and(inArray(entries.id, edges.map((e) => e.entryId)), visibleEntries(viewer)));
  const shown = new Set(visible.map((v) => v.id));
  if (shown.size === 0) return { items: [], more: truncated };

  const order: { id: string; depth: number }[] = [];
  const flatten = (nodes: RemixNode[], depth: number) => {
    for (const node of nodes) {
      order.push({ id: node.id, depth });
      flatten(node.children, depth + 1);
    }
  };
  flatten(buildRemixTree(rootId, edges, shown), 1);
  const listed = order.slice(0, REMIX_TREE_LIMIT);
  const cards = new Map((await hydrateEntryCards(db, listed.map((o) => o.id), viewer.id)).map((c) => [c.id, c]));
  const items = listed.flatMap(({ id, depth }) => {
    const card = cards.get(id);
    return card ? [{ id: card.id, title: card.title, author: card.author, publishedAt: card.publishedAt, depth }] : [];
  });
  return { items, more: truncated || order.length > listed.length };
}

export async function loadRemixTree(db: DbOrTx, viewer: FeedViewer, rootId: string): Promise<RemixTreeItem[]> {
  return (await loadRemixTreePage(db, viewer, rootId)).items;
}
