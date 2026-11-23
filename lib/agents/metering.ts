import "server-only";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentAuthorizations, agentRequests, agentRuns, usageLedger, users } from "@/lib/db/schema";
import { allowanceToPct, type GoTokens } from "./go-client";
import { ensureLedger, getAllowance, periodOf } from "./ledger";
import { AUTHORIZATION_EXPOSURE_MS, AUTHORIZATION_RETENTION_DAYS, CALL_EXPOSURE_PCT, POOL_WINDOW_HOURS, POOL_WINDOW_LIMIT_PCT } from "./limits";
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
    const [live] = await tx.select({ userId: agentRuns.userId, agent: agentRuns.agent }).from(agentRuns).where(eq(agentRuns.id, input.runId)).for("update");
    // A report can arrive after its build was deleted. The authorization recorded when the call was allowed still names the
    // member and the kind of build, so the charge lands where it belongs instead of being dropped (#21).
    const [authorized] =
      !live && input.callId
        ? await tx.select({ userId: agentAuthorizations.userId, agent: agentAuthorizations.agent }).from(agentAuthorizations).where(and(eq(agentAuthorizations.runId, input.runId), eq(agentAuthorizations.callId, input.callId)))
        : [];
    const run = live ?? authorized;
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
        agent: run.agent,
        createdAt: now,
      })
      .onConflictDoNothing({ target: [agentRequests.runId, agentRequests.callId] })
      .returning({ id: agentRequests.id });
    if (input.callId) await tx.delete(agentAuthorizations).where(and(eq(agentAuthorizations.runId, input.runId), eq(agentAuthorizations.callId, input.callId)));
    if (inserted.length === 0) return { usagePct, unreported, duplicate: true };
    if (live) {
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
    }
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
export async function authorizeRequest(db: Db, runId: string, role: Role, now = new Date(), callId?: string): Promise<Authorization> {
  const [run] = await db
    .select({ userId: agentRuns.userId, agent: agentRuns.agent, status: agentRuns.status, ownerStatus: users.status, ownerDeletionRequestedAt: users.deletionRequestedAt })
    .from(agentRuns)
    .leftJoin(users, eq(users.id, agentRuns.userId))
    .where(eq(agentRuns.id, runId));
  if (!run || (run.status !== "running" && run.status !== "needs_input")) {
    return { allowed: false, reason: "run_ended", message: "This run has ended." };
  }
  if (!memberMayBuild({ status: run.ownerStatus, deletionRequestedAt: run.ownerDeletionRequestedAt })) return { allowed: false, reason: "ineligible", message: "This account can no longer build." };

  // The member's row is the lock, so concurrent calls from one member are decided one after the other. Calls already allowed
  // and not yet reported count as exposure: near a cap, a new call waits for them instead of spending the same allowance (#23).
  // The exposure is only an assumption used to refuse; what is debited is always what Go reports.
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, run.userId)).for("update");
    const allowance = await getAllowance(tx, run.userId, now);
    const [{ inFlight }] = await tx
      .select({ inFlight: sql<number>`count(*)`.mapWith(Number) })
      .from(agentAuthorizations)
      .where(and(eq(agentAuthorizations.userId, run.userId), gte(agentAuthorizations.createdAt, new Date(now.getTime() - AUTHORIZATION_EXPOSURE_MS))));
    const exposure = inFlight * CALL_EXPOSURE_PCT;
    if (allowance.blocked === "month" || allowance.remainingPct - exposure <= 0) return { allowed: false, reason: "month", message: "Your usage for this month is spent." } as const;
    if (allowance.blocked === "week" || allowance.weeklyRemainingPct - exposure <= 0) return { allowed: false, reason: "week", message: "Your usage for this week is spent." } as const;
    if (callId) await tx.insert(agentAuthorizations).values({ runId, callId, userId: run.userId, agent: run.agent, createdAt: now }).onConflictDoNothing();
    return { allowed: true, route: getModel(role) } as const;
  });
}

/** Removes authorizations whose report never came, once nothing could still deliver it (the proxy keeps unsent reports for the same time). */
export async function pruneAuthorizations(db: DbOrTx, now = new Date()): Promise<number> {
  const rows = await db
    .delete(agentAuthorizations)
    .where(lt(agentAuthorizations.createdAt, new Date(now.getTime() - AUTHORIZATION_RETENTION_DAYS * 24 * 60 * 60 * 1000)))
    .returning({ callId: agentAuthorizations.callId });
  return rows.length;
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
