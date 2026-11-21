import "server-only";
import { and, asc, desc, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentEventBatches, agentEvents, agentRuns, appSlugs, users, type AgentRun, type AgentRunOptions } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import type { AgentEvent, StoredAgentEvent } from "./events";
import { claimAppSlug, claimAutoSlug } from "./app-slugs";
import { deleteMemberApp } from "./apps-client";
import { estimateRun } from "./estimates";
import { getAllowance } from "./ledger";
import {
  DEFAULT_RUN_MINUTES,
  MAX_ACTIVE_RUNS_PER_MEMBER,
  MAX_EVENT_BYTES_PER_RUN,
  MAX_EVENTS_PER_RUN,
  MAX_SANDBOXES,
  MAX_TENANTS_PER_SANDBOX,
  PROMPT_MAX_CHARS,
  stepCapFor,
} from "./limits";
import { isPeak, nextOffPeak } from "./peak";

export const ACTIVE_STATUSES = ["queued", "running", "needs_input"] as const;
export const TERMINAL_STATUSES = ["done", "failed", "cancelled"] as const;

export type NewRun = {
  agent: AgentRun["agent"];
  prompt: string;
  parentRunId?: string | null;
  entryId?: string | null;
  /** The project a remix copies, kept on the run so the credit survives even if the original's saved run is erased before the remix is posted. */
  remixOfEntryId?: string | null;
  /** Wait for off-peak hours when the run is created in peak hours. */
  offPeak?: boolean;
  title?: string;
  /**
   * The address the member chose for a new build or a remix (lib/agents/app-slug.ts), claimed with the run so a name that is
   * taken fails here, before the build waits in line. Left out, the run gets one made from its title or request.
   * A change to a finished app has none: it keeps the address of the app it continues.
   */
  appSlug?: string | null;
  repoUrl?: string | null;
  options?: AgentRunOptions | null;
};

/**
 * Creates a queued run for a member. Refuses when the member has nothing left this month or week, already has
 * two runs going, or is asking too often. The run starts when the dispatcher (lib/agents/scheduler.ts) places it.
 */
export async function createRun(db: Db, userId: string, input: NewRun, now = new Date()): Promise<AgentRun> {
  const prompt = input.prompt.trim();
  if (prompt.length < 3) throw new UserError("Say what it should do.", "invalid");
  if (prompt.length > PROMPT_MAX_CHARS) throw new UserError(`Keep it under ${PROMPT_MAX_CHARS} characters.`, "invalid");
  const [member] = await db.select({ status: users.status }).from(users).where(eq(users.id, userId));
  if (member?.status !== "active") throw new UserError("Only active members can build.", "forbidden");
  await rateLimit(db, "agentRun", userId);
  const allowance = await getAllowance(db, userId, now);
  if (allowance.blocked === "month") throw new UserError(`Your usage for this month is spent. It resets on ${allowance.resetsAt.toISOString().slice(0, 10)}.`, "usage_spent");
  if (allowance.blocked === "week") throw new UserError("Your usage for this week is spent. It frees up as the week rolls on.", "usage_spent");

  const peak = isPeak(now);
  const estimate = await estimateRun(db, input.agent);
  return db.transaction(async (tx) => {
    // The member's row is the lock: two submissions from one member count and insert one after the other.
    const [owner] = await tx.select({ status: users.status }).from(users).where(eq(users.id, userId)).for("update");
    if (owner?.status !== "active") throw new UserError("Only active members can build.", "forbidden");
    const [{ active }] = await tx
      .select({ active: sql<number>`count(*)`.mapWith(Number) })
      .from(agentRuns)
      .where(and(eq(agentRuns.userId, userId), inArray(agentRuns.status, [...ACTIVE_STATUSES])));
    if (active >= MAX_ACTIVE_RUNS_PER_MEMBER) throw new UserError("You already have two builds going. Wait for one to finish or cancel it.", "too_many_active");
    const [run] = await tx
      .insert(agentRuns)
      .values({
        userId,
        agent: input.agent,
        parentRunId: input.parentRunId ?? null,
        entryId: input.entryId ?? null,
      remixOfEntryId: input.remixOfEntryId ?? null,
        prompt,
        title: input.title ?? null,
        repoUrl: input.repoUrl ?? null,
        options: input.options ?? null,
        peak,
        scheduledFor: input.offPeak && peak ? nextOffPeak(now) : null,
        estimateLowPct: (estimate.lowPct / 100) * allowance.grantedPct,
        estimateHighPct: (estimate.highPct / 100) * allowance.grantedPct,
        queuedAt: now,
      })
      .returning();
    if ((input.agent !== "ship_it" || input.parentRunId) && input.agent !== "remix") return run;
    const claim = { userId, runId: run.id, now };
    let appSlug = input.appSlug;
    if (appSlug) await claimAppSlug(tx, { ...claim, slug: appSlug });
    else appSlug = await claimAutoSlug(tx, { ...claim, text: run.title ?? prompt });
    await tx.update(agentRuns).set({ appSlug }).where(eq(agentRuns.id, run.id));
    return { ...run, appSlug };
  });
}

/** A member's run, or null: never another member's. */
export async function getRun(db: DbOrTx, userId: string, runId: string): Promise<AgentRun | null> {
  const [run] = await db.select().from(agentRuns).where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, userId)));
  return run ?? null;
}

export async function listRuns(db: DbOrTx, userId: string, limit = 30): Promise<AgentRun[]> {
  return db.select().from(agentRuns).where(eq(agentRuns.userId, userId)).orderBy(desc(agentRuns.createdAt)).limit(limit);
}

/** Cancels a queued or running run. The sandbox is torn down by settleRun; the proxy refuses the run's next model call. */
export async function cancelRun(db: Db, userId: string, runId: string, now = new Date()): Promise<AgentRun> {
  const run = await getRun(db, userId, runId);
  if (!run) throw new UserError("That run was not found.", "not_found");
  if (!(ACTIVE_STATUSES as readonly string[]).includes(run.status)) return run;
  const [updated] = await db
    .update(agentRuns)
    .set({ status: "cancelled", finishedAt: now })
    .where(and(eq(agentRuns.id, runId), inArray(agentRuns.status, [...ACTIVE_STATUSES])))
    .returning();
  return updated ?? run;
}

/**
 * Deletes a build the member no longer wants. A finished app goes whole: every run of theirs that shares its address (the build
 * and its changes), the live files and saved source on the apps Worker, and the address itself, which is held 30 days like one
 * freed by account erasure. A failed or stopped run, or a Launch Kit or Portfolio run, goes alone, and the app it belongs to
 * stays while another run of the member still uses its address. Nothing is deleted while any of the runs is still going or holds a
 * place in a sandbox (the caller settles a finished run first), because the row is the only record of that tenant.
 * Projects posted from the build stay, and so do the per-call usage rows: the member's allowance is counted from them, so
 * deleting a build never gives usage back.
 */
export async function deleteRun(db: Db, userId: string, runId: string, deleteApp: (slug: string) => Promise<void> = deleteMemberApp, now = new Date()): Promise<void> {
  const run = await getRun(db, userId, runId);
  if (!run) throw new UserError("That run was not found.", "not_found");
  const wholeApp = run.status === "done" && run.appSlug !== null && run.agent !== "launch_kit";
  const readGroup = (tx: DbOrTx) =>
    wholeApp
      ? tx.select().from(agentRuns).where(and(eq(agentRuns.userId, userId), eq(agentRuns.appSlug, run.appSlug!), sql`${agentRuns.agent} <> 'launch_kit'`))
      : tx.select().from(agentRuns).where(eq(agentRuns.id, run.id));
  const unsettled = (group: AgentRun[]) => {
    if (group.some((r) => (ACTIVE_STATUSES as readonly string[]).includes(r.status))) throw new UserError("Stop this build before you delete it.", "invalid");
    if (group.some((r) => r.sandboxRowId !== null)) throw new UserError("This build is still shutting down. Try again in a minute.", "invalid");
  };
  const stillUsed = async (tx: DbOrTx, slugs: string[], ids: string[]) =>
    slugs.length === 0
      ? new Set<string>()
      : new Set(
          (await tx.select({ slug: agentRuns.appSlug }).from(agentRuns).where(and(eq(agentRuns.userId, userId), inArray(agentRuns.appSlug, slugs), notInArray(agentRuns.id, ids)))).map((r) => r.slug!),
        );

  const group = await readGroup(db);
  unsettled(group);
  const ids = group.map((r) => r.id);
  const slugs = [...new Set(group.flatMap((r) => (r.appSlug ? [r.appSlug] : [])))];
  const kept = await stillUsed(db, slugs, ids);
  const gone = slugs.filter((slug) => !kept.has(slug));
  for (const slug of gone) await deleteApp(slug);

  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const current = await readGroup(tx);
    unsettled(current);
    if (current.length !== ids.length || (await stillUsed(tx, gone, ids)).size > 0) throw new UserError("This build changed while it was being deleted. Try again.", "invalid");
    await tx.delete(agentEvents).where(inArray(agentEvents.runId, ids));
    await tx.delete(agentEventBatches).where(inArray(agentEventBatches.runId, ids));
    await tx.delete(agentRuns).where(inArray(agentRuns.id, ids));
    if (gone.length > 0) {
      await tx
        .update(appSlugs)
        .set({ releasedAt: now, userId: null, runId: null })
        .where(and(inArray(appSlugs.slug, gone), eq(appSlugs.userId, userId), isNull(appSlugs.releasedAt)));
    }
  });
}

export type IngestResult = { accepted: number; finished: boolean; duplicate?: boolean };

/**
 * Appends events from the runner to a run and folds their effect into the run row: the plan, the step count, the live
 * address, and the terminal state. Events for a run that is queued, finished or cancelled are dropped, so a cancelled
 * run stops showing progress at once. Sequence numbers are assigned under a row lock, so batches never interleave.
 * `batchId` is the runner's id for one batch, kept when it sends the batch again after a lost answer: a batch id seen
 * before for the run is acknowledged and stored nothing, so a retry never repeats text, steps or sequence numbers.
 */
export async function ingestEvents(db: Db, runId: string, events: AgentEvent[], now = new Date(), batchId?: string): Promise<IngestResult> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(eq(agentRuns.id, runId)).for("update");
    if (!run || (run.status !== "running" && run.status !== "needs_input")) return { accepted: 0, finished: false };
    if (batchId) {
      const fresh = await tx.insert(agentEventBatches).values({ runId, batchId }).onConflictDoNothing().returning({ batchId: agentEventBatches.batchId });
      if (fresh.length === 0) return { accepted: 0, finished: false, duplicate: true };
    }
    const [{ last, bytes }] = await tx
      .select({
        last: sql<number>`coalesce(max(${agentEvents.seq}), 0)`.mapWith(Number),
        bytes: sql<number>`coalesce(sum(octet_length(${agentEvents.payload}::text)), 0)`.mapWith(Number),
      })
      .from(agentEvents)
      .where(eq(agentEvents.runId, runId));
    const stepCap = stepCapFor(run);
    const ends = events.some((e) => e.kind === "done" || e.kind === "error");
    if (!ends && (last + events.length > MAX_EVENTS_PER_RUN || bytes > MAX_EVENT_BYTES_PER_RUN || (stepCap !== null && run.stepCount >= stepCap))) {
      events = [{ kind: "error", message: "The build went past its limits and was stopped.", retryable: false }];
    }
    const patch: Partial<typeof agentRuns.$inferInsert> = {};
    let steps = 0;
    let status: AgentRun["status"] = run.status;
    const rows = [];
    for (const [i, event] of events.entries()) {
      const { kind, ...payload } = event;
      rows.push({ runId, seq: last + i + 1, kind, payload: payload as Record<string, unknown>, createdAt: now });
      if (event.kind === "plan") patch.plan = { summary: event.summary, steps: event.steps };
      if (event.kind === "tool" && event.state !== "running") steps += 1;
      if (event.kind === "needs_input") status = "needs_input";
      else if (status === "needs_input") status = "running";
      if (event.kind === "done") {
        status = "done";
        patch.liveUrl = event.liveUrl ?? run.liveUrl;
        patch.repoUrl = event.repoUrl ?? run.repoUrl;
      }
      if (event.kind === "error") {
        status = "failed";
        patch.error = event.message;
      }
    }
    await tx.insert(agentEvents).values(rows);
    const finished = status === "done" || status === "failed";
    if (finished) await tx.delete(agentEventBatches).where(eq(agentEventBatches.runId, runId));
    await tx
      .update(agentRuns)
      .set({ ...patch, status, stepCount: run.stepCount + steps, finishedAt: finished ? now : run.finishedAt })
      .where(eq(agentRuns.id, runId));
    return { accepted: rows.length, finished };
  });
}

/** Events after `afterSeq`, oldest first, for the stream and the first paint of the run page. */
export async function readEvents(db: DbOrTx, runId: string, afterSeq = 0, limit = 500): Promise<StoredAgentEvent[]> {
  const rows = await db
    .select()
    .from(agentEvents)
    .where(and(eq(agentEvents.runId, runId), sql`${agentEvents.seq} > ${afterSeq}`))
    .orderBy(asc(agentEvents.seq))
    .limit(limit);
  return rows.map((r) => ({ seq: r.seq, at: r.createdAt.toISOString(), event: { kind: r.kind, ...r.payload } as AgentEvent }));
}

export type QueueInfo = { position: number; estimatedStartAt: Date; highLoad: boolean; scheduledFor: Date | null };

/**
 * Where a queued run stands: its place among runs waiting, and when it should start from the median run length and the
 * 20 places there are (docs/agents.md 7b). "High load" is shown whenever every place is taken.
 */
export async function getQueueInfo(db: DbOrTx, run: AgentRun, now = new Date()): Promise<QueueInfo | null> {
  if (run.status !== "queued") return null;
  const ahead = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(agentRuns)
    .where(and(eq(agentRuns.status, "queued"), lt(agentRuns.queuedAt, run.queuedAt)));
  const [{ running }] = await db
    .select({ running: sql<number>`count(*)`.mapWith(Number) })
    .from(agentRuns)
    .where(inArray(agentRuns.status, ["running", "needs_input"]));
  const capacity = MAX_SANDBOXES * MAX_TENANTS_PER_SANDBOX;
  const position = ahead[0].n + 1;
  const waves = Math.max(0, Math.ceil((position + running - capacity) / capacity));
  return {
    position,
    estimatedStartAt: new Date(now.getTime() + waves * (await medianRunMinutes(db)) * 60_000),
    highLoad: running >= capacity,
    scheduledFor: run.scheduledFor,
  };
}

async function medianRunMinutes(db: DbOrTx): Promise<number> {
  const rows = await db
    .select({ ms: sql<number>`extract(epoch from (${agentRuns.finishedAt} - ${agentRuns.startedAt})) * 1000`.mapWith(Number) })
    .from(agentRuns)
    .where(and(eq(agentRuns.status, "done"), sql`${agentRuns.startedAt} is not null`))
    .orderBy(desc(agentRuns.finishedAt))
    .limit(100);
  if (rows.length < 5) return DEFAULT_RUN_MINUTES;
  const sorted = rows.map((r) => r.ms).sort((a, b) => a - b);
  return Math.max(1, Math.round(sorted[Math.floor(sorted.length / 2)] / 60_000));
}
