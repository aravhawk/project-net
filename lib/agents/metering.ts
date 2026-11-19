import "server-only";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentRequests, agentRuns, usageLedger, users } from "@/lib/db/schema";
import { allowanceToPct, type GoTokens } from "./go-client";
import { ensureLedger, getAllowance, periodOf } from "./ledger";
import { POOL_WINDOW_HOURS, POOL_WINDOW_LIMIT_PCT } from "./limits";
import { getModel, type Role } from "./models";

/** Pool percent one call of a role usually uses, until real requests replace it. Used only when Go sends no allowance. */
const DEFAULT_ROLE_PCT: Record<Role, number> = {
  plan: 0.004,
  build: 0.0025,
  read: 0.003,
  write: 0.003,
  write_formal: 0.005,
  rescue: 0.005,
};

async function medianPct(db: DbOrTx, role: Role): Promise<number> {
  const rows = await db
    .select({ pct: agentRequests.usagePct })
    .from(agentRequests)
    .where(and(eq(agentRequests.role, role), eq(agentRequests.estimated, false)))
    .orderBy(desc(agentRequests.createdAt))
    .limit(200);
  if (rows.length < 5) return DEFAULT_ROLE_PCT[role];
  const sorted = rows.map((r) => r.pct).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export type RecordedRequest = { runId: string; role: Role; model: string; usagePct: number | null; tokens: GoTokens; latencyMs?: number | null };

/**
 * Stores one model call and debits the member: the request row, the run's totals, the monthly ledger and the lifetime
 * token count move together. `usagePct` is Go's own `opencode.allowance` converted to percent of the pool; when a response
 * carries none, our median for the role is used and the row is marked as estimated.
 */
export async function recordRequest(db: Db, input: RecordedRequest, now = new Date()) {
  return db.transaction(async (tx) => {
    const [run] = await tx.select({ userId: agentRuns.userId }).from(agentRuns).where(eq(agentRuns.id, input.runId)).for("update");
    if (!run) return null;
    const estimated = input.usagePct === null;
    const usagePct = input.usagePct ?? (await medianPct(tx, input.role));
    const { tokens } = input;
    const total = tokens.in + tokens.out + tokens.cacheRead + tokens.cacheWrite;
    await tx.insert(agentRequests).values({
      runId: input.runId,
      userId: run.userId,
      model: input.model,
      role: input.role,
      usagePct,
      estimated,
      tokensIn: tokens.in,
      tokensOut: tokens.out,
      tokensCacheRead: tokens.cacheRead,
      tokensCacheWrite: tokens.cacheWrite,
      latencyMs: input.latencyMs ?? null,
      createdAt: now,
    });
    await tx
      .update(agentRuns)
      .set({
        usagePct: sql`${agentRuns.usagePct} + ${usagePct}`,
        tokensIn: sql`${agentRuns.tokensIn} + ${tokens.in}`,
        tokensOut: sql`${agentRuns.tokensOut} + ${tokens.out}`,
        tokensCacheRead: sql`${agentRuns.tokensCacheRead} + ${tokens.cacheRead}`,
        tokensCacheWrite: sql`${agentRuns.tokensCacheWrite} + ${tokens.cacheWrite}`,
      })
      .where(eq(agentRuns.id, input.runId));
    await ensureLedger(tx, run.userId, now);
    await tx
      .update(usageLedger)
      .set({ usedPct: sql`${usageLedger.usedPct} + ${usagePct}` })
      .where(and(eq(usageLedger.userId, run.userId), eq(usageLedger.period, periodOf(now))));
    await tx.update(users).set({ lifetimeTokens: sql`${users.lifetimeTokens} + ${total}` }).where(eq(users.id, run.userId));
    return { usagePct, estimated };
  });
}

/** Go reports the allowance as a number whose unit is fixed in go-client.ts; this converts a proxy report. */
export function reportedPct(allowance: number | null): number | null {
  return allowance === null ? null : allowanceToPct(allowance);
}

export type Authorization =
  | { allowed: true; route: ReturnType<typeof getModel> }
  | { allowed: false; reason: "run_ended" | "month" | "week"; message: string };

/**
 * Asked by the LLM proxy before every model call. A call is refused when the run is no longer active (finished or
 * cancelled) or the member has spent their month or week. A run already under way may finish its current call, so
 * a member is never charged for a response they cannot use.
 */
export async function authorizeRequest(db: Db, runId: string, role: Role, now = new Date()): Promise<Authorization> {
  const [run] = await db.select({ userId: agentRuns.userId, status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, runId));
  if (!run || (run.status !== "running" && run.status !== "needs_input")) {
    return { allowed: false, reason: "run_ended", message: "This run has ended." };
  }
  const allowance = await getAllowance(db, run.userId, now);
  if (allowance.blocked === "month") return { allowed: false, reason: "month", message: "Your usage for this month is spent." };
  if (allowance.blocked === "week") return { allowed: false, reason: "week", message: "Your usage for this week is spent." };
  return { allowed: true, route: getModel(role) };
}

/** Share of the whole pool used in the last five hours. New runs queue above POOL_WINDOW_LIMIT_PCT. */
export async function poolWindowUsedPct(db: DbOrTx, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ used: sql<number>`coalesce(sum(${agentRequests.usagePct}), 0)`.mapWith(Number) })
    .from(agentRequests)
    .where(gte(agentRequests.createdAt, new Date(now.getTime() - POOL_WINDOW_HOURS * 60 * 60 * 1000)));
  return row.used;
}

export async function poolIsBusy(db: DbOrTx, now = new Date()): Promise<boolean> {
  return (await poolWindowUsedPct(db, now)) > POOL_WINDOW_LIMIT_PCT;
}
