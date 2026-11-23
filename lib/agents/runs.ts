import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentEventBatches, agentEvents, agentRuns, users, type AgentRun, type AgentRunOptions } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import type { AgentEvent, StoredAgentEvent } from "./events";
import { launchKitSlug } from "./app-slug";
import { claimAppSlug, claimAutoSlug, reconcileAppSlug, releaseAppSlugsOf } from "./app-slugs";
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
import { memberMayBuild } from "./metering";

export const ACTIVE_STATUSES = ["queued", "running", "needs_input"] as const;

/** The kinds of run that execute in a sandbox. Portfolio and recaps run in the LLM proxy Worker with no sandbox. */
export const SANDBOX_AGENTS: AgentRun["agent"][] = ["ship_it", "remix", "launch_kit"];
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
  const [member] = await db.select({ status: users.status, deletionRequestedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, userId));
  if (!member || !memberMayBuild(member)) throw new UserError("Only active members can build.", "forbidden");
  await rateLimit(db, "agentRun", userId);
  const allowance = await getAllowance(db, userId, now);
  if (allowance.blocked === "month" && allowance.totalPct <= 0) throw new UserError(`This month's shared usage is already given out to other members. It resets on ${allowance.resetsAt.toISOString().slice(0, 10)}.`, "usage_spent");
  if (allowance.blocked === "month") throw new UserError(`Your usage for this month is spent. It resets on ${allowance.resetsAt.toISOString().slice(0, 10)}.`, "usage_spent");
  if (allowance.blocked === "week") throw new UserError("Your usage for this week is spent. It frees up as the week rolls on.", "usage_spent");

  const peak = isPeak(now);
  const estimate = await estimateRun(db, input.agent);
  return db.transaction(async (tx) => {
    // The member's row is the lock: two submissions from one member count and insert one after the other.
    const [owner] = await tx.select({ status: users.status, deletionRequestedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, userId)).for("update");
    if (!owner || !memberMayBuild(owner)) throw new UserError("Only active members can build.", "forbidden");
    const [{ active }] = await tx
      .select({ active: sql<number>`count(*)`.mapWith(Number) })
      .from(agentRuns)
      .where(and(eq(agentRuns.userId, userId), inArray(agentRuns.status, [...ACTIVE_STATUSES])));
    if (active >= MAX_ACTIVE_RUNS_PER_MEMBER) throw new UserError("You already have two builds going. Wait for one to finish or cancel it.", "too_many_active");
    // A change to a finished app is bound to that app's address now, under the owner's lock: the parent must still be a finished,
    // undeleted build of the member's own with an address that is theirs, and no other change to the same app may be waiting or
    // running, since two would start from the same version and one would overwrite the other.
    let editSlug: string | null = null;
    if (input.agent === "ship_it" && input.parentRunId) {
      const [parent] = await tx.select().from(agentRuns).where(and(eq(agentRuns.id, input.parentRunId), eq(agentRuns.userId, userId))).for("update");
      if (!parent || (parent.agent !== "ship_it" && parent.agent !== "remix") || parent.status !== "done" || parent.deletingAt) throw new UserError("Only a finished build can be changed.", "invalid");
      if (!parent.appSlug) throw new UserError("This build has no saved address, so it cannot be changed.", "invalid");
      if (!(await reconcileAppSlug(tx, { slug: parent.appSlug, userId, runId: parent.id }))) throw new UserError("This app's address no longer belongs to you, so it cannot be changed.", "forbidden");
      const [busy] = await tx
        .select({ id: agentRuns.id })
        .from(agentRuns)
        .where(and(eq(agentRuns.userId, userId), eq(agentRuns.appSlug, parent.appSlug), inArray(agentRuns.status, [...ACTIVE_STATUSES])))
        .limit(1);
      if (busy) throw new UserError("This app is already being changed. Wait for that to finish first.", "too_many_active");
      editSlug = parent.appSlug;
    }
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
        appSlug: editSlug,
        options: input.offPeak ? { ...(input.options ?? {}), offPeak: true } : (input.options ?? null),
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

/** A member's run, or null: never another member's. A build whose deletion has started reads as gone, except to the deletion itself. */
export async function getRun(db: DbOrTx, userId: string, runId: string, options: { deleting?: boolean } = {}): Promise<AgentRun | null> {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, userId), options.deleting ? undefined : isNull(agentRuns.deletingAt)));
  return run ?? null;
}

export async function listRuns(db: DbOrTx, userId: string, limit = 30): Promise<AgentRun[]> {
  return db.select().from(agentRuns).where(and(eq(agentRuns.userId, userId), isNull(agentRuns.deletingAt))).orderBy(desc(agentRuns.createdAt)).limit(limit);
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
 * Deletes a build the member no longer wants, in two steps so a failure at either leaves a state that can be finished.
 *
 * First the deletion is **reserved** under the owner's lock: the build (and, for a finished app, every run that shares its
 * address) is checked to be idle and is marked `deleting_at`, which hides it, and stops it being changed, retried or remixed
 * from then on. Only then is anything wiped: the live files and saved source on the apps Worker (idempotent), and the rows and
 * the address are finalized. If the Worker or the database fails in between, the reservation stays and the deletion is
 * finished by the member's retry or by the maintenance pass (`finishPendingRunDeletions`); the app is never wiped while its
 * build can still be started again.
 *
 * A finished app goes whole: every run of theirs that shares its address (the build and its changes), the live files and
 * saved source, and the address itself, which is released and held for SLUG_HOLD_DAYS (`claimAppSlug`). A failed or stopped run, or a Launch Kit
 * or Portfolio run, goes alone, and the app it belongs to stays while another run of the member still uses its address. Nothing
 * is deleted while any of the runs is still going or holds a place in a sandbox (the caller settles a finished run first),
 * because the row is the only record of that tenant. Projects posted from the build stay.
 */
export async function deleteRun(db: Db, userId: string, runId: string, deleteApp: (slug: string) => Promise<void> = deleteMemberApp, now = new Date()): Promise<void> {
  const ids = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const run = await getRun(tx, userId, runId, { deleting: true });
    if (!run) throw new UserError("That run was not found.", "not_found");
    const wholeApp = run.status === "done" && run.appSlug !== null && run.agent !== "launch_kit";
    const group = wholeApp
      ? await tx.select().from(agentRuns).where(and(eq(agentRuns.userId, userId), eq(agentRuns.appSlug, run.appSlug!), sql`${agentRuns.agent} <> 'launch_kit'`)).for("update")
      : await tx.select().from(agentRuns).where(eq(agentRuns.id, run.id)).for("update");
    if (group.some((r) => (ACTIVE_STATUSES as readonly string[]).includes(r.status))) throw new UserError("Stop this build before you delete it.", "invalid");
    if (group.some((r) => r.sandboxRowId !== null)) throw new UserError("This build is still shutting down. Try again in a minute.", "invalid");
    const reserved = group.map((r) => r.id);
    await tx.update(agentRuns).set({ deletingAt: now }).where(and(inArray(agentRuns.id, reserved), isNull(agentRuns.deletingAt)));
    return reserved;
  });
  await completeRunDeletion(db, userId, ids, deleteApp, now);
}

/**
 * Wipes and finalizes runs whose deletion was reserved: removes their apps from the Worker, then deletes the rows and releases the
 * addresses. Safe to repeat. An address is wiped and released only when the registry names this member (a historical collision, where
 * two members' old runs carry one address, must never take down the other member's app, #4); a Launch Kit run's artifact address is
 * derived from its own run id and never from what the row says.
 */
async function completeRunDeletion(db: Db, userId: string, ids: string[], deleteApp: (slug: string) => Promise<void>, now: Date): Promise<void> {
  const owned = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const group = await tx.select().from(agentRuns).where(and(eq(agentRuns.userId, userId), inArray(agentRuns.id, ids), isNotNull(agentRuns.deletingAt)));
    const slugs = [...new Set(group.flatMap((r) => (r.appSlug && r.agent !== "launch_kit" ? [r.appSlug] : [])))];
    const stillUsed = new Set(
      slugs.length === 0
        ? []
        : (await tx.select({ slug: agentRuns.appSlug }).from(agentRuns).where(and(eq(agentRuns.userId, userId), inArray(agentRuns.appSlug, slugs), notInArray(agentRuns.id, ids)))).map((r) => r.slug!),
    );
    const mine: string[] = [];
    for (const slug of slugs.filter((s) => !stillUsed.has(s))) {
      const owner = group.find((r) => r.appSlug === slug)!;
      if (await reconcileAppSlug(tx, { slug, userId, runId: owner.id })) mine.push(slug);
    }
    return { ids: group.map((r) => r.id), apps: mine, artifacts: group.filter((r) => r.agent === "launch_kit").map((r) => launchKitSlug(r.id)) };
  });
  for (const slug of [...owned.apps, ...owned.artifacts]) await deleteApp(slug);
  if (owned.ids.length === 0) return;

  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    await tx.delete(agentEvents).where(inArray(agentEvents.runId, owned.ids));
    await tx.delete(agentEventBatches).where(inArray(agentEventBatches.runId, owned.ids));
    await tx.delete(agentRuns).where(inArray(agentRuns.id, owned.ids));
    await releaseAppSlugsOf(tx, userId, owned.apps, now);
  });
}

/** Finishes deletions that were reserved but not completed (the Worker or the database failed after the reservation). Called by the maintenance pass. */
export async function finishPendingRunDeletions(db: Db, deleteApp: (slug: string) => Promise<void> = deleteMemberApp, now = new Date()): Promise<{ finished: number; failed: number }> {
  const pending = await db
    .select({ id: agentRuns.id, userId: agentRuns.userId })
    .from(agentRuns)
    .where(and(isNotNull(agentRuns.deletingAt), isNull(agentRuns.sandboxRowId), notInArray(agentRuns.status, [...ACTIVE_STATUSES])));
  const byUser = new Map<string, string[]>();
  for (const { id, userId } of pending) byUser.set(userId, [...(byUser.get(userId) ?? []), id]);
  let finished = 0;
  let failed = 0;
  for (const [userId, ids] of byUser) {
    try {
      await completeRunDeletion(db, userId, ids, deleteApp, now);
      finished += ids.length;
    } catch (err) {
      console.error("finishing a build deletion failed, will retry", userId, err);
      failed += ids.length;
    }
  }
  return { finished, failed };
}

export type IngestResult = { accepted: number; finished: boolean; duplicate?: boolean };

/**
 * Appends events from the runner to a run and folds their effect into the run row: the plan, the step count, the live
 * address, and the terminal state. Events for a run that is queued, finished or cancelled are dropped, so a cancelled
 * run stops showing progress at once. Sequence numbers are assigned under a row lock, so batches never interleave.
 * `batchId` is the runner's id for one batch, kept when it sends the batch again after a lost answer: a batch id seen
 * before for the run is acknowledged and stored nothing, so a retry never repeats text, steps or sequence numbers. That
 * acknowledgement is `duplicate` when another sender stored the batch. `claim` names the delivery attempt sending it: when the
 * stored batch carries the same claim, the sender is repeating its own batch after a lost answer, and it is told the batch
 * is stored (accepted 0, not a duplicate) so it carries on instead of mistaking its own claim for someone else's.
 */
export async function ingestEvents(db: Db, runId: string, events: AgentEvent[], now = new Date(), batchId?: string, claim?: string): Promise<IngestResult> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(eq(agentRuns.id, runId)).for("update");
    if (!run || (run.status !== "running" && run.status !== "needs_input")) return { accepted: 0, finished: false };
    if (batchId) {
      const fresh = await tx.insert(agentEventBatches).values({ runId, batchId, claim: claim ?? null }).onConflictDoNothing().returning({ batchId: agentEventBatches.batchId });
      if (fresh.length === 0) {
        const [stored] = await tx.select({ claim: agentEventBatches.claim }).from(agentEventBatches).where(and(eq(agentEventBatches.runId, runId), eq(agentEventBatches.batchId, batchId)));
        return { accepted: 0, finished: false, ...(claim && stored?.claim === claim ? {} : { duplicate: true }) };
      }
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
  // Only work that can run ahead of this build counts: sandbox builds that are due now (not waiting for off-peak hours, not a
  // Portfolio draft, which needs no sandbox), and only places that are actually held in a sandbox.
  const ahead = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.status, "queued"),
        lt(agentRuns.queuedAt, run.queuedAt),
        inArray(agentRuns.agent, SANDBOX_AGENTS),
        or(isNull(agentRuns.scheduledFor), lte(agentRuns.scheduledFor, now)),
      ),
    );
  const [{ running }] = await db
    .select({ running: sql<number>`count(*)`.mapWith(Number) })
    .from(agentRuns)
    .where(isNotNull(agentRuns.sandboxRowId));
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
