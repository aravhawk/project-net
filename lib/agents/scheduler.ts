import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { agentRuns, agentSandboxes, type AgentRun } from "@/lib/db/schema";
import { poolIsBusy } from "./metering";
import { MAX_SANDBOXES, MAX_TENANTS_PER_SANDBOX, MIN_JOIN_REMAINING_MS, RUN_TOKEN_TTL_SECONDS, SANDBOX_LIFETIME_MS, STEP_CAPS } from "./limits";
import { ingestEvents } from "./runs";
import { getAgentProxySecret } from "./env";
import { buildRunnerConfig, resolveAppSlug, RunRefused } from "./runner-launch";
import { signToken } from "./signing";
import { addTenantScript, describeTenant, freeSlot, planPlacement, removeTenantScript, runAsTenantCommand } from "./sandbox/tenancy";
import type { SandboxProvider } from "./sandbox/types";

/** The kinds of run that execute in a sandbox. Portfolio and recaps run in the LLM proxy Worker with no sandbox. */
export const SANDBOX_AGENTS: AgentRun["agent"][] = ["ship_it", "remix", "launch_kit"];

export type SchedulerDeps = {
  provider: SandboxProvider;
  now?: () => Date;
  mintRunToken?: (runId: string) => Promise<string>;
  proxyUrl?: string;
};

/** How long a run may take before the sweep fails it, with five minutes of slack over the cap. */
export function runDeadlineMinutes(run: Pick<AgentRun, "agent" | "parentRunId">): number {
  if (run.agent === "ship_it") return (run.parentRunId ? STEP_CAPS.edit : STEP_CAPS.ship_it).minutes + 5;
  if (run.agent === "remix") return STEP_CAPS.remix.minutes + 5;
  return STEP_CAPS.launch_kit.minutes + 5;
}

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
  for (let guard = 0; guard < MAX_SANDBOXES * MAX_TENANTS_PER_SANDBOX; guard += 1) {
    if (await poolIsBusy(db, now)) break;
    const claimed = await claimNext(db, d, now);
    if (!claimed) break;
    started += 1;
    await launch(db, d, claimed, now);
  }
  return { started };
}

async function claimNext(db: Db, d: SchedulerDeps, now: Date): Promise<Claimed | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_KEY})`);
    const [run] = await tx
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.status, "queued"),
          inArray(agentRuns.agent, SANDBOX_AGENTS),
          or(isNull(agentRuns.scheduledFor), lt(agentRuns.scheduledFor, new Date(now.getTime() + 1))),
        ),
      )
      .orderBy(asc(agentRuns.queuedAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!run) return null;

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
    const sandboxes = rows.map((s) => ({ id: s.id, expiresAt: s.expiresAt.getTime(), tenantSlots: slotsBySandbox.get(s.id) ?? [] }));

    let placement = planPlacement({ sandboxes, now: now.getTime(), minRemainingMs: MIN_JOIN_REMAINING_MS });
    let target: { rowId: string; providerId: string; slot: number; created: boolean } | null = null;
    for (let attempt = 0; attempt < 2 && !target; attempt += 1) {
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
          if (!d.provider.isCapacityError(err)) throw err;
          placement = planPlacement({ sandboxes, now: now.getTime(), capacityError: true, minRemainingMs: MIN_JOIN_REMAINING_MS });
        }
        continue;
      }
      const joinId = placement.join;
      const row = rows.find((s) => s.id === joinId)!;
      const slot = freeSlot(slotsBySandbox.get(row.id) ?? []);
      if (slot === null) return null;
      target = { rowId: row.id, providerId: row.providerId, slot, created: false };
    }
    if (!target) return null;

    await tx.update(agentSandboxes).set({ tenants: sql`${agentSandboxes.tenants} + 1` }).where(eq(agentSandboxes.id, target.rowId));
    const [updated] = await tx
      .update(agentRuns)
      .set({ status: "running", sandboxRowId: target.rowId, tenantSlot: target.slot, startedAt: now })
      .where(eq(agentRuns.id, run.id))
      .returning();
    return { run: updated, sandbox: target };
  });
}

const LOCK_KEY = 7_426_113;

async function launch(db: Db, d: SchedulerDeps, { run, sandbox }: Claimed, now: Date) {
  try {
    const token = await (d.mintRunToken ?? defaultToken)(run.id);
    if (d.provider.name === "fake") {
      await resolveAppSlug(db, run).catch(() => null);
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
    await d.provider.exec(sandbox.providerId, addTenantScript(run.id, sandbox.slot), { user: "root", timeoutMs: 60_000 });
    await d.provider.writeFiles(sandbox.providerId, [{ path: `${tenant.home}/run.json`, data: config }], { user: "root" });
    await d.provider.exec(sandbox.providerId, `chown ${tenant.user}: ${tenant.home}/run.json`, { user: "root" });
    await d.provider.exec(sandbox.providerId, runAsTenantCommand(tenant, "pn-runner run.json", { runToken: token }), {
      user: "root",
      background: true,
    });
  } catch (err) {
    console.error("agent run failed to start", run.id, err);
    const refused = err instanceof RunRefused;
    await ingestEvents(db, run.id, [{ kind: "error", message: refused ? err.message : "The build could not start. Nothing was charged. Try again.", retryable: !refused }], now);
    await settleRun(db, run.id, d);
  }
}

/**
 * Releases what a finished, failed or cancelled run held: its tenant place, and the sandbox when it was the last tenant.
 * Safe to call any number of times, and from any request: the first call to find the run still holding a place wins.
 * Shared tenants are removed the moment their run ends (docs/agents.md 7b).
 */
export async function settleRun(db: Db, runId: string, deps?: SchedulerDeps | Promise<SchedulerDeps>): Promise<void> {
  const released = await db.transaction(async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(eq(agentRuns.id, runId)).for("update");
    if (!run || !run.sandboxRowId || run.status === "running" || run.status === "needs_input" || run.status === "queued") return null;
    await tx.update(agentRuns).set({ sandboxRowId: null, tenantSlot: null }).where(eq(agentRuns.id, runId));
    const [box] = await tx
      .update(agentSandboxes)
      .set({ tenants: sql`greatest(${agentSandboxes.tenants} - 1, 0)` })
      .where(eq(agentSandboxes.id, run.sandboxRowId))
      .returning();
    const last = box.tenants === 0;
    if (last) await tx.update(agentSandboxes).set({ status: "closed" }).where(eq(agentSandboxes.id, box.id));
    return { providerId: box.providerId, slot: run.tenantSlot, last };
  });
  if (!released) return;
  const d = await (deps ?? (await import("./provider")).defaultSchedulerDeps());
  try {
    if (d.provider.name === "fake") return;
    if (released.last) await d.provider.destroy(released.providerId);
    else if (released.slot !== null) await d.provider.exec(released.providerId, removeTenantScript(runId, released.slot), { user: "root", timeoutMs: 30_000 });
  } catch (err) {
    console.error("agent sandbox cleanup failed", runId, err);
  }
}

/**
 * The maintenance pass (every ten minutes): fails runs that overran their time or whose sandbox expired, releases what
 * finished runs still hold, closes expired sandboxes, then starts whatever now fits.
 */
export async function maintainAgentRuns(db: Db, deps: SchedulerDeps | Promise<SchedulerDeps>) {
  const d = await deps;
  const now = d.now?.() ?? new Date();
  const active = await db
    .select({ run: agentRuns, expiresAt: agentSandboxes.expiresAt })
    .from(agentRuns)
    .leftJoin(agentSandboxes, eq(agentSandboxes.id, agentRuns.sandboxRowId))
    .where(inArray(agentRuns.status, ["running", "needs_input"]));
  let failed = 0;
  for (const { run, expiresAt } of active) {
    const overran = run.startedAt && now.getTime() - run.startedAt.getTime() > runDeadlineMinutes(run) * 60_000;
    const lost = expiresAt && expiresAt.getTime() < now.getTime();
    if (!overran && !lost) continue;
    const message = lost ? "The build computer shut down before it finished. Try again." : "The build took longer than allowed. Try again.";
    await ingestEvents(db, run.id, [{ kind: "error", message, retryable: true }], now);
    failed += 1;
  }
  const leftovers = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(isNotNull(agentRuns.sandboxRowId), inArray(agentRuns.status, ["done", "failed", "cancelled"])));
  for (const { id } of leftovers) await settleRun(db, id, d);
  await db.update(agentSandboxes).set({ status: "closed" }).where(and(eq(agentSandboxes.status, "active"), lt(agentSandboxes.expiresAt, now), eq(agentSandboxes.tenants, 0)));
  const { started } = await dispatchQueuedRuns(db, d);
  return { failed, settled: leftovers.length, started };
}
