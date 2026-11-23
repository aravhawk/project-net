import "server-only";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRequests, agentRuns, users, type AgentRun } from "@/lib/db/schema";
import { getAllowance, periodOf, periodTotals, type Allowance } from "./ledger";

/** `agent` is null for spending recorded before the kind was kept on each call whose build was deleted since. */
export type AgentUsage = { agent: AgentRun["agent"] | null; runs: number; usedPct: number };

export type UsageSummary = {
  allowance: Allowance;
  /** Pool percent used this month per kind of agent, largest first. */
  perAgent: AgentUsage[];
  recent: AgentRun[];
  /** The share-of-month denominator for a run: the grant and bonus of the month it ran in (#42). */
  basisFor: (at: Date) => number;
  lifetimeTokens: number;
  hideLifetimeTokens: boolean;
};

/** Everything Settings > Usage shows for one member. */
export async function getUsageSummary(db: DbOrTx, userId: string, now = new Date()): Promise<UsageSummary> {
  const allowance = await getAllowance(db, userId, now);
  const kind = sql<AgentRun["agent"] | null>`coalesce(${agentRequests.agent}, ${agentRuns.agent}::text)`;
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [spend, recent, [member]] = await Promise.all([
    db
      .select({
        agent: kind,
        runs: sql<number>`count(distinct ${agentRequests.runId})`.mapWith(Number),
        usedPct: sql<number>`coalesce(sum(${agentRequests.usagePct}), 0)`.mapWith(Number),
      })
      .from(agentRequests)
      .leftJoin(agentRuns, eq(agentRuns.id, agentRequests.runId))
      .where(and(eq(agentRequests.userId, userId), gte(agentRequests.createdAt, monthStart)))
      .groupBy(kind)
      .orderBy(desc(sql`sum(${agentRequests.usagePct})`)),
    db.select().from(agentRuns).where(eq(agentRuns.userId, userId)).orderBy(desc(agentRuns.createdAt)).limit(25),
    db.select({ t: users.lifetimeTokens, h: users.hideLifetimeTokens }).from(users).where(eq(users.id, userId)),
  ]);
  const basisFor = await periodTotals(db, userId, [...new Set(recent.map((r) => periodOf(r.createdAt)).concat(periodOf(now)))]);
  return { allowance, perAgent: spend, recent, basisFor, lifetimeTokens: member?.t ?? 0, hideLifetimeTokens: member?.h ?? false };
}

export async function setLifetimeTokensHidden(db: DbOrTx, userId: string, hidden: boolean) {
  await db.update(users).set({ hideLifetimeTokens: hidden }).where(eq(users.id, userId));
}
