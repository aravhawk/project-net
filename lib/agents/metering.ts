import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentRequests, agentRuns, usageLedger, users } from "@/lib/db/schema";
import { allowanceToPct, type GoTokens } from "./go-client";
import { ensureLedger, getAllowance, periodOf } from "./ledger";
import { POOL_WINDOW_HOURS, POOL_WINDOW_LIMIT_PCT } from "./limits";
import { getModel, type Role } from "./models";

export type RecordedRequest = {
  runId: string;
  /** Stable for one model call and kept across report retries; a repeated report is ignored. Defaults to a fresh id for callers that never retry. */
  callId?: string;
  role: Role;
  model: string;
  usagePct: number | null;
  tokens: GoTokens;
  latencyMs?: number | null;
  /** HTTP status the provider answered with. */
  status?: number | null;
};

/**
 * Stores one model call and debits the member: the request row, the run's totals, the monthly ledger and the lifetime
 * token count move together, once per `callId`. `usagePct` is Go's own `opencode.allowance` converted to percent of
 * the pool. When a response carries none (an unreachable provider, a failed call, a response without usage) the row is
 * stored as unreported and the member is debited nothing: the ledger never holds an estimate.
 */
export async function recordRequest(db: Db, input: RecordedRequest, now = new Date()) {
  return db.transaction(async (tx) => {
    const [run] = await tx.select({ userId: agentRuns.userId }).from(agentRuns).where(eq(agentRuns.id, input.runId)).for("update");
    if (!run) return null;
    const unreported = input.usagePct === null;
    const usagePct = input.usagePct ?? 0;
    const { tokens } = input;
    const total = tokens.in + tokens.out + tokens.cacheRead + tokens.cacheWrite;
    const inserted = await tx
      .insert(agentRequests)
      .values({
        runId: input.runId,
        callId: input.callId ?? crypto.randomUUID(),
        userId: run.userId,
        model: input.model,
        role: input.role,
        usagePct,
        unreported,
        status: input.status ?? null,
        tokensIn: tokens.in,
        tokensOut: tokens.out,
        tokensCacheRead: tokens.cacheRead,
        tokensCacheWrite: tokens.cacheWrite,
        latencyMs: input.latencyMs ?? null,
        createdAt: now,
      })
      .onConflictDoNothing({ target: [agentRequests.runId, agentRequests.callId] })
      .returning({ id: agentRequests.id });
    if (inserted.length === 0) return { usagePct, unreported, duplicate: true };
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
    return { usagePct, unreported, duplicate: false };
  });
}

/** Go reports the allowance as a number whose unit is fixed in go-client.ts; this converts a proxy report. */
export function reportedPct(allowance: number | null): number | null {
  return allowance === null ? null : allowanceToPct(allowance);
}

/** A member may start or continue agent work while active and without a pending account deletion request, the same rule as `requireActiveMember`. */
export const memberMayBuild = (member: { status: string | null; deletionRequestedAt: Date | null }) => member.status === "active" && !member.deletionRequestedAt;

export type Authorization =
  | { allowed: true; route: ReturnType<typeof getModel> }
  | { allowed: false; reason: "run_ended" | "ineligible" | "month" | "week"; message: string };

/**
 * Asked by the LLM proxy before every model call. A call is refused when the run is no longer active (finished or
 * cancelled), the member is no longer active (suspended, banned or deleted) or has asked to delete their account, or the member has spent their month or
 * week. A call already authorized may finish, so a member is never charged for a response they cannot use.
 */
export async function authorizeRequest(db: Db, runId: string, role: Role, now = new Date()): Promise<Authorization> {
  const [run] = await db
    .select({ userId: agentRuns.userId, status: agentRuns.status, ownerStatus: users.status, ownerDeletionRequestedAt: users.deletionRequestedAt })
    .from(agentRuns)
    .leftJoin(users, eq(users.id, agentRuns.userId))
    .where(eq(agentRuns.id, runId));
  if (!run || (run.status !== "running" && run.status !== "needs_input")) {
    return { allowed: false, reason: "run_ended", message: "This run has ended." };
  }
  if (!memberMayBuild({ status: run.ownerStatus, deletionRequestedAt: run.ownerDeletionRequestedAt })) return { allowed: false, reason: "ineligible", message: "This account can no longer build." };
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
