import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { agentRuns, agentSandboxes, users, type AgentRun } from "@/lib/db/schema";
import { memberMayBuild, poolIsBusy } from "./metering";
import { isVersionPublished } from "./apps-client";
import { appAddress } from "./runner-launch";
import { MAX_SANDBOXES, MAX_TENANTS_PER_SANDBOX, MIN_JOIN_REMAINING_MS, RUN_TOKEN_TTL_SECONDS, SANDBOX_LIFETIME_MS } from "./limits";
import { ingestEvents, SANDBOX_AGENTS } from "./runs";
import { getAgentProxySecret } from "./env";
import { buildRunnerConfig, claimSlug, runDeadlineMinutes, RunRefused } from "./runner-launch";
import { signToken } from "./signing";
import { addTenantScript, DEFAULT_TENANT_LIMITS, describeTenant, freeSlot, LIMITS_EXIT_CODE, planPlacement, removeTenantScript, runAsTenantCommand, runTokenPath, verifyTenantLimitsScript } from "./sandbox/tenancy";
import type { SandboxProvider } from "./sandbox/types";

export { SANDBOX_AGENTS };

export type SchedulerDeps = {
  provider: SandboxProvider;
  now?: () => Date;
  mintRunToken?: (runId: string) => Promise<string>;
  proxyUrl?: string;
  /** Whether the apps Worker holds this version of an app as live. Defaults to a signed request to the Worker. */
  isPublished?: (slug: string, version: string) => Promise<boolean>;
};

export { runDeadlineMinutes };

const defaultToken = (runId: string) => signToken(getAgentProxySecret(), "run", runId, RUN_TOKEN_TTL_SECONDS);

type Claimed = { run: AgentRun; sandbox: { rowId: string; providerId: string; slot: number; created: boolean } };

/**
 * Starts as many queued runs as there is room for, oldest first. A run waits while the pool's five hour window is over
 * its limit, while its off-peak time has not come, and while all 20 places (10 sandboxes, two tenants each) are taken.
 * Each started run gets its own Linux user in a sandbox; a fresh sandbox is used while the vendor has room, and a
 * sandbox with a free place and at least 25 minutes left only when it does not (docs/agents.md 7b).
 */
export async function dispatchQueuedRuns(db: Db, deps: SchedulerDeps | Promise<SchedulerDeps>): Promise<{ started: number }> {
  const d = await deps;
  const now = d.now?.() ?? new Date();
  let started = 0;
  await cancelIneligibleQueuedRuns(db, now);
  for (let guard = 0; guard < MAX_SANDBOXES * MAX_TENANTS_PER_SANDBOX; guard += 1) {
    if (await poolIsBusy(db, now)) break;
    const claimed = await claimNext(db, d, now);
    if (!claimed) break;
    if (claimed === "failed") continue;
    started += 1;
    await launch(db, d, claimed, now);
  }
  return { started };
}

/**
 * Cancels queued runs whose owner is no longer active (suspended, banned or deleted), so they never start and never hold up the
 * runs behind them. A member who asked to delete their account keeps the runs queued but they are never claimed
 * (`claimNext`), the same rule model calls already follow (`memberMayBuild`); the purge removes them with the account.
 */
async function cancelIneligibleQueuedRuns(db: Db, now: Date) {
  const inactive = db.select({ id: users.id }).from(users).where(sql`${users.status} <> 'active'`);
  await db
    .update(agentRuns)
    .set({ status: "cancelled", error: "This build was cancelled because the account is no longer active.", finishedAt: now })
    .where(and(eq(agentRuns.status, "queued"), inArray(agentRuns.userId, inactive)));
}

/** The next queued run placed in a sandbox, null when nothing can start now, or "failed" when the sandbox could not be created and the run was failed instead of left waiting. */
async function claimNext(db: Db, d: SchedulerDeps, now: Date): Promise<Claimed | "failed" | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_KEY})`);
    const [claimed] = await tx
      .select({ run: agentRuns })
      .from(agentRuns)
      .innerJoin(users, eq(users.id, agentRuns.userId))
      .where(
        and(
          eq(agentRuns.status, "queued"),
          eq(users.status, "active"),
          isNull(users.deletionRequestedAt),
          inArray(agentRuns.agent, SANDBOX_AGENTS),
          or(isNull(agentRuns.scheduledFor), lt(agentRuns.scheduledFor, new Date(now.getTime() + 1))),
        ),
      )
      .orderBy(asc(agentRuns.queuedAt))
      .limit(1)
      .for("update", { of: agentRuns, skipLocked: true });
    if (!claimed) return null;
    const run = claimed.run;

    const rows = await tx
      .select()
      .from(agentSandboxes)
      .where(and(eq(agentSandboxes.status, "active"), sql`${agentSandboxes.expiresAt} > ${now}`));
    const slotsBySandbox = new Map<string, number[]>();
    const held = await tx
      .select({ sandboxRowId: agentRuns.sandboxRowId, slot: agentRuns.tenantSlot })
      .from(agentRuns)
      .where(and(isNotNull(agentRuns.sandboxRowId), isNotNull(agentRuns.tenantSlot)));
    for (const h of held) slotsBySandbox.set(h.sandboxRowId!, [...(slotsBySandbox.get(h.sandboxRowId!) ?? []), h.slot!]);
    const sandboxes = rows.map((s) => ({ id: s.id, expiresAt: s.expiresAt.getTime(), tenantSlots: slotsBySandbox.get(s.id) ?? [], shareable: s.limitsVerified }));

    let placement = planPlacement({ sandboxes, now: now.getTime(), minRemainingMs: MIN_JOIN_REMAINING_MS });
    let target: { rowId: string; providerId: string; slot: number; created: boolean } | null = null;
    for (let attempt = 0; attempt < 2 + sandboxes.length && !target; attempt += 1) {
      if (placement === "queue") return null;
      if (placement === "new") {
        try {
          const created = await d.provider.create({
            timeoutMs: SANDBOX_LIFETIME_MS,
            cpuCount: 2,
            metadata: { runId: run.id, userId: run.userId },
            envs: {},
          });
          const [row] = await tx
            .insert(agentSandboxes)
            .values({ provider: d.provider.name, providerId: created.id, expiresAt: created.expiresAt })
            .returning();
          target = { rowId: row.id, providerId: created.id, slot: 0, created: true };
        } catch (err) {
          if (!d.provider.isCapacityError(err)) {
            console.error("agent sandbox could not be created", run.id, err);
            await tx
              .update(agentRuns)
              .set({ status: "failed", error: "The build could not start. Nothing was charged. Try again.", finishedAt: now })
              .where(eq(agentRuns.id, run.id));
            return "failed";
          }
          placement = planPlacement({ sandboxes, now: now.getTime(), capacityError: true, minRemainingMs: MIN_JOIN_REMAINING_MS });
        }
        continue;
      }
      const joinId = placement.join;
      const row = await lockJoinable(tx, joinId, now);
      if (!row) {
        // It closed, expired or lost its verified limits between the read above and now: look for another place without it.
        const stale = sandboxes.find((s) => s.id === joinId)!;
        stale.shareable = false;
        placement = planPlacement({ sandboxes, now: now.getTime(), minRemainingMs: MIN_JOIN_REMAINING_MS });
        continue;
      }
      target = { rowId: row.box.id, providerId: row.box.providerId, slot: row.slot, created: false };
    }
    if (!target) return null;

    await tx.update(agentSandboxes).set({ tenants: sql`${agentSandboxes.tenants} + 1` }).where(and(eq(agentSandboxes.id, target.rowId), eq(agentSandboxes.status, "active")));
    const [updated] = await tx
      .update(agentRuns)
      .set({ status: "running", sandboxRowId: target.rowId, tenantSlot: target.slot, startedAt: now })
      .where(eq(agentRuns.id, run.id))
      .returning();
    return { run: updated, sandbox: target };
  });
}

const LOCK_KEY = 7_426_113;

/**
 * Locks a sandbox's row and checks, under the lock, that a second tenant may still be placed in it: it is still active, not
 * about to expire, has verified limits, and has a free slot. The last tenant of a sandbox closes it under the same row lock
 * (`settleRun`), so a run is never placed in a sandbox that is being destroyed: whichever of the two takes the lock first wins.
 */
export async function lockJoinable(tx: Parameters<Parameters<Db["transaction"]>[0]>[0], id: string, now: Date): Promise<{ box: typeof agentSandboxes.$inferSelect; slot: NonNullable<ReturnType<typeof freeSlot>> } | null> {
  const [box] = await tx.select().from(agentSandboxes).where(eq(agentSandboxes.id, id)).for("update");
  if (!box || box.status !== "active" || !box.limitsVerified || box.expiresAt.getTime() - now.getTime() < MIN_JOIN_REMAINING_MS) return null;
  const held = await tx.select({ slot: agentRuns.tenantSlot }).from(agentRuns).where(eq(agentRuns.sandboxRowId, id));
  const slot = freeSlot(held.flatMap((h) => (h.slot === null ? [] : [h.slot])));
  return slot === null ? null : { box, slot };
}

async function launch(db: Db, d: SchedulerDeps, { run, sandbox }: Claimed, now: Date) {
  try {
    const token = await (d.mintRunToken ?? defaultToken)(run.id);
    if (d.provider.name === "fake") {
      await claimSlug(db, run).catch(() => null);
      await d.provider.exec(sandbox.providerId, run.parentRunId ? "pn-runner --edit" : "pn-runner", {
        background: true,
        env: { PN_RUN_ID: run.id, PN_RUN_AGENT: run.agent, ...(run.parentRunId ? { PN_PARENT_RUN_ID: run.parentRunId } : {}) },
      });
      return;
    }
    const tenant = describeTenant(run.id, sandbox.slot);
    const config = JSON.stringify(
      await buildRunnerConfig(db, { run, slot: sandbox.slot, provider: d.provider, sandboxId: sandbox.providerId, proxyUrl: d.proxyUrl ?? process.env.LLM_PROXY_URL ?? null }),
    );
    const step = async (what: string, command: string) => {
      const result = await d.provider.exec(sandbox.providerId, command, { user: "root", timeoutMs: 60_000 });
      if (result.exitCode !== 0) throw new Error(`${what} exited with ${result.exitCode}: ${result.stderr.slice(-500)}`);
    };
    if (sandbox.created) {
      await step("tenant setup", addTenantScript(run.id, sandbox.slot));
      // The first tenant has a sandbox to itself, but a second may join it later, so its limits must be known to hold.
      const probe = await d.provider.exec(sandbox.providerId, verifyTenantLimitsScript(run.id, sandbox.slot), { user: "root", timeoutMs: 30_000 });
      if (probe.exitCode === 0) await db.update(agentSandboxes).set({ limitsVerified: true }).where(eq(agentSandboxes.id, sandbox.rowId));
    } else {
      const added = await d.provider.exec(sandbox.providerId, addTenantScript(run.id, sandbox.slot, DEFAULT_TENANT_LIMITS, { strictLimits: true }), { user: "root", timeoutMs: 60_000 });
      if (added.exitCode !== 0 && added.exitCode !== LIMITS_EXIT_CODE) throw new Error(`tenant setup exited with ${added.exitCode}: ${added.stderr.slice(-500)}`);
      const verified = added.exitCode === 0 && (await d.provider.exec(sandbox.providerId, verifyTenantLimitsScript(run.id, sandbox.slot), { user: "root", timeoutMs: 30_000 })).exitCode === 0;
      if (!verified) {
        await requeueUnshared(db, d, run, sandbox);
        return;
      }
    }
    await d.provider.writeFiles(
      sandbox.providerId,
      [
        { path: `${tenant.home}/run.json`, data: config },
        { path: runTokenPath(tenant), data: token },
      ],
      { user: "root" },
    );
    await step("run file ownership change", `chown ${tenant.user}: ${tenant.home}/run.json ${runTokenPath(tenant)} && chmod 0400 ${runTokenPath(tenant)}`);
    await d.provider.exec(sandbox.providerId, runAsTenantCommand(tenant, "pn-runner run.json", { withRunToken: true }), {
      user: "root",
      background: true,
      timeoutMs: runDeadlineMinutes(run) * 60_000,
    });
    // A cancel that came in while the tenant was being set up has already released this place, so settleRun will not
    // look at it again: remove the tenant that was just created.
    const [current] = await db.select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, run.id));
    if (current && (current.status === "done" || current.status === "failed" || current.status === "cancelled")) {
      await d.provider.exec(sandbox.providerId, removeTenantScript(run.id, sandbox.slot), { user: "root", timeoutMs: 30_000 }).catch((err) => console.error("agent tenant cleanup failed", run.id, err));
    }
  } catch (err) {
    console.error("agent run failed to start", run.id, err);
    const refused = err instanceof RunRefused;
    await ingestEvents(db, run.id, [{ kind: "error", message: refused ? err.message : "The build could not start. Nothing was charged. Try again.", retryable: !refused }], now);
    await settleRun(db, run.id, d);
  }
}

/**
 * A tenant that joined a sandbox whose limits turned out not to be in effect is removed again and its run goes back to the
 * queue with its place in line, so one build with no memory cap can never take down an unrelated member's run. The sandbox
 * stops taking second tenants. A removal that fails is an error: the tenant is still there, so its place stays taken.
 */
async function requeueUnshared(db: Db, d: SchedulerDeps, run: AgentRun, sandbox: Claimed["sandbox"]) {
  const removed = await d.provider.exec(sandbox.providerId, removeTenantScript(run.id, sandbox.slot), { user: "root", timeoutMs: 30_000 });
  if (removed.exitCode !== 0) throw new Error(`tenant removal exited with ${removed.exitCode}: ${removed.stderr.slice(-500)}`);
  await db.transaction(async (tx) => {
    await tx.update(agentSandboxes).set({ limitsVerified: false, tenants: sql`greatest(${agentSandboxes.tenants} - 1, 0)` }).where(eq(agentSandboxes.id, sandbox.rowId));
    await tx.update(agentRuns).set({ status: "queued", sandboxRowId: null, tenantSlot: null, startedAt: null }).where(and(eq(agentRuns.id, run.id), eq(agentRuns.status, "running")));
  });
}

/**
 * Releases what a finished, failed or cancelled run held: its tenant place, and the sandbox when it was the last tenant.
 * Safe to call any number of times, and from any request. Shared tenants are removed the moment their run ends
 * (docs/agents.md 7b).
 *
 * The run keeps its place (so nothing else is started in that slot) until the provider confirms the teardown: a failed
 * tenant removal leaves the run holding it, and the maintenance pass calls this again. When the last tenant leaves, the
 * sandbox row moves to `closing` and only becomes `closed` once the sandbox is destroyed.
 */
export async function settleRun(db: Db, runId: string, deps?: SchedulerDeps | Promise<SchedulerDeps>): Promise<void> {
  const [held] = await db
    .select({ run: agentRuns, box: agentSandboxes })
    .from(agentRuns)
    .innerJoin(agentSandboxes, eq(agentSandboxes.id, agentRuns.sandboxRowId))
    .where(and(eq(agentRuns.id, runId), inArray(agentRuns.status, ["done", "failed", "cancelled"])));
  if (!held) return;
  const d = await (deps ?? (await import("./provider")).defaultSchedulerDeps());
  const now = d.now?.() ?? new Date();
  const gone = d.provider.name === "fake" || held.box.expiresAt.getTime() <= now.getTime();
  if (!gone && held.run.tenantSlot !== null) {
    try {
      const result = await d.provider.exec(held.box.providerId, removeTenantScript(runId, held.run.tenantSlot), { user: "root", timeoutMs: 30_000 });
      if (result.exitCode !== 0) throw new Error(`tenant removal exited with ${result.exitCode}: ${result.stderr.slice(-500)}`);
    } catch (err) {
      console.error("agent tenant cleanup failed, will retry", runId, err);
      return;
    }
  }
  const emptied = await db.transaction(async (tx) => {
    const [box] = await tx.select().from(agentSandboxes).where(eq(agentSandboxes.id, held.box.id)).for("update");
    const [run] = await tx.select({ sandboxRowId: agentRuns.sandboxRowId }).from(agentRuns).where(eq(agentRuns.id, runId)).for("update");
    if (!box || run?.sandboxRowId !== box.id) return false;
    await tx.update(agentRuns).set({ sandboxRowId: null, tenantSlot: null }).where(eq(agentRuns.id, runId));
    await tx.update(agentSandboxes).set({ tenants: sql`greatest(${agentSandboxes.tenants} - 1, 0)` }).where(eq(agentSandboxes.id, box.id));
    const [{ remaining }] = await tx
      .select({ remaining: sql<number>`count(*)`.mapWith(Number) })
      .from(agentRuns)
      .where(eq(agentRuns.sandboxRowId, box.id));
    if (remaining > 0) return false;
    if (box.status === "active") await tx.update(agentSandboxes).set({ status: "closing" }).where(eq(agentSandboxes.id, box.id));
    return true;
  });
  if (emptied) await destroyClosing(db, d, [{ id: held.box.id, providerId: held.box.providerId, expiresAt: held.box.expiresAt }], now);
}

/** Destroys sandboxes with no tenants left and marks each closed only once the provider has done it. A failure leaves it `closing` for the next pass. */
async function destroyClosing(db: Db, d: SchedulerDeps, boxes: { id: string; providerId: string; expiresAt: Date }[], now: Date) {
  for (const box of boxes) {
    try {
      if (d.provider.name !== "fake" && box.expiresAt.getTime() > now.getTime()) await d.provider.destroy(box.providerId);
    } catch (err) {
      console.error("agent sandbox cleanup failed, will retry", box.id, err);
      continue;
    }
    await db.update(agentSandboxes).set({ status: "closed" }).where(eq(agentSandboxes.id, box.id));
  }
}

/**
 * Whether a run that stopped reporting had already published its version. The runner publishes a version named after its run
 * id, and the apps Worker keeps that name as the live version, so the Worker's own record is the receipt: a run whose version
 * is live finished its work even when the event relay was down for the final report (#14). Edits to one app never overlap
 * (`createRun`), so a later edit cannot have replaced the version before this check. Launch Kit and a lookup that fails count as not published.
 */
async function publishedAlready(run: AgentRun, d: SchedulerDeps): Promise<boolean> {
  if (!run.appSlug || (run.agent !== "ship_it" && run.agent !== "remix")) return false;
  try {
    return await (d.isPublished ?? isVersionPublished)(run.appSlug, run.id);
  } catch (err) {
    console.error("could not check whether a build was published", run.id, err);
    return false;
  }
}

const safeAddress = (slug: string): string | undefined => {
  try {
    return appAddress(slug);
  } catch {
    return undefined;
  }
};

/**
 * The maintenance pass (every ten minutes): fails runs that overran their time or whose sandbox expired, releases what
 * finished runs still hold, closes expired sandboxes, then starts whatever now fits.
 */
export async function maintainAgentRuns(db: Db, deps: SchedulerDeps | Promise<SchedulerDeps>) {
  const d = await deps;
  const now = d.now?.() ?? new Date();
  const active = await db
    .select({ run: agentRuns, expiresAt: agentSandboxes.expiresAt, ownerStatus: users.status, ownerDeletionRequestedAt: users.deletionRequestedAt })
    .from(agentRuns)
    .leftJoin(agentSandboxes, eq(agentSandboxes.id, agentRuns.sandboxRowId))
    .leftJoin(users, eq(users.id, agentRuns.userId))
    .where(inArray(agentRuns.status, ["running", "needs_input"]));
  let failed = 0;
  for (const { run, expiresAt, ownerStatus, ownerDeletionRequestedAt } of active) {
    const overran = run.startedAt && now.getTime() - run.startedAt.getTime() > runDeadlineMinutes(run) * 60_000;
    const lost = expiresAt && expiresAt.getTime() < now.getTime();
    const ineligible = !memberMayBuild({ status: ownerStatus, deletionRequestedAt: ownerDeletionRequestedAt });
    if (!overran && !lost && !ineligible) continue;
    if (!ineligible && (await publishedAlready(run, d))) {
      await ingestEvents(db, run.id, [{ kind: "done", liveUrl: run.liveUrl ?? safeAddress(run.appSlug!), summary: "The new version was published. The final report did not arrive, so this build was finished from what the app server holds." }], now);
      continue;
    }
    const message = ineligible
      ? "This build stopped because the account is no longer active."
      : lost
        ? "The build computer shut down before it finished. Try again."
        : "The build took longer than allowed. Try again.";
    await ingestEvents(db, run.id, [{ kind: "error", message, retryable: !ineligible }], now);
    failed += 1;
  }
  const leftovers = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(isNotNull(agentRuns.sandboxRowId), inArray(agentRuns.status, ["done", "failed", "cancelled"])));
  for (const { id } of leftovers) await settleRun(db, id, d);
  await destroyClosing(db, d, await db.select().from(agentSandboxes).where(eq(agentSandboxes.status, "closing")), now);
  await db.update(agentSandboxes).set({ status: "closed" }).where(and(eq(agentSandboxes.status, "active"), lt(agentSandboxes.expiresAt, now), eq(agentSandboxes.tenants, 0)));
  const { started } = await dispatchQueuedRuns(db, d);
  return { failed, settled: leftovers.length, started };
}
