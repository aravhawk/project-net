import "server-only";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRequests, agentRuns, users, type AgentRun } from "@/lib/db/schema";
import { getAllowance, type Allowance } from "./ledger";

export type AgentUsage = { agent: AgentRun["agent"]; runs: number; usedPct: number };

export type UsageSummary = {
  allowance: Allowance;
  /** Pool percent used this month per kind of agent, largest first. */
  perAgent: AgentUsage[];
  recent: AgentRun[];
  lifetimeTokens: number;
  hideLifetimeTokens: boolean;
};

/** Everything Settings > Usage shows for one member. */
export async function getUsageSummary(db: DbOrTx, userId: string, now = new Date()): Promise<UsageSummary> {
  const allowance = await getAllowance(db, userId, now);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [spend, recent, [member]] = await Promise.all([
    db
      .select({
        agent: agentRuns.agent,
        runs: sql<number>`count(distinct ${agentRuns.id})`.mapWith(Number),
        usedPct: sql<number>`coalesce(sum(${agentRequests.usagePct}), 0)`.mapWith(Number),
      })
      .from(agentRequests)
      .innerJoin(agentRuns, eq(agentRuns.id, agentRequests.runId))
      .where(and(eq(agentRequests.userId, userId), gte(agentRequests.createdAt, monthStart)))
      .groupBy(agentRuns.agent)
      .orderBy(desc(sql`sum(${agentRequests.usagePct})`)),
    db.select().from(agentRuns).where(eq(agentRuns.userId, userId)).orderBy(desc(agentRuns.createdAt)).limit(25),
    db.select({ t: users.lifetimeTokens, h: users.hideLifetimeTokens }).from(users).where(eq(users.id, userId)),
  ]);
  return { allowance, perAgent: spend, recent, lifetimeTokens: member?.t ?? 0, hideLifetimeTokens: member?.h ?? false };
}

export async function setLifetimeTokensHidden(db: DbOrTx, userId: string, hidden: boolean) {
  await db.update(users).set({ hideLifetimeTokens: hidden }).where(eq(users.id, userId));
}
