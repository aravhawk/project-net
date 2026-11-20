import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRequests, usageLedger } from "@/lib/db/schema";
import { MEMBER_MONTHLY_PCT } from "./limits";

/** yyyy-mm in UTC, the key of a member's monthly allowance. */
export function periodOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}

/** The first moment of the next UTC month: when usage resets. */
export function periodResetsAt(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
}

export type Allowance = {
  period: string;
  resetsAt: Date;
  /** Pool percent. */
  grantedPct: number;
  bonusPct: number;
  usedPct: number;
  totalPct: number;
  remainingPct: number;
  /** What a member sees: the share of their own month still available, 0 to 100. */
  leftPct: number;
  weeklyCapPct: number;
  weeklyUsedPct: number;
  weeklyRemainingPct: number;
  /** When the oldest spend in the rolling week ages out, or null when nothing was spent this week. */
  weeklyFreesAt: Date | null;
  /** Why no new run may start, or null. */
  blocked: "month" | "week" | null;
};

/** Pool percent to the percent of one member's month it represents. */
export function toMemberPct(poolPct: number, basis = MEMBER_MONTHLY_PCT): number {
  return (poolPct / basis) * 100;
}

export async function ensureLedger(db: DbOrTx, userId: string, now: Date) {
  const period = periodOf(now);
  await db.insert(usageLedger).values({ userId, period, grantedPct: MEMBER_MONTHLY_PCT }).onConflictDoNothing();
  const [row] = await db.select().from(usageLedger).where(and(eq(usageLedger.userId, userId), eq(usageLedger.period, period)));
  return row;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function getAllowance(db: DbOrTx, userId: string, now = new Date()): Promise<Allowance> {
  const ledger = await ensureLedger(db, userId, now);
  const [week] = await db
    .select({
      used: sql<number>`coalesce(sum(${agentRequests.usagePct}), 0)`.mapWith(Number),
      oldest: sql<Date | null>`min(${agentRequests.createdAt})`.mapWith((v) => (v ? new Date(v) : null)),
    })
    .from(agentRequests)
    .where(and(eq(agentRequests.userId, userId), gte(agentRequests.createdAt, new Date(now.getTime() - WEEK_MS))));
  const totalPct = ledger.grantedPct + ledger.bonusPct;
  const remainingPct = Math.max(0, totalPct - ledger.usedPct);
  const weeklyCapPct = totalPct / 2;
  const weeklyRemainingPct = Math.max(0, weeklyCapPct - week.used);
  return {
    period: ledger.period,
    resetsAt: periodResetsAt(now),
    grantedPct: ledger.grantedPct,
    bonusPct: ledger.bonusPct,
    usedPct: ledger.usedPct,
    totalPct,
    remainingPct,
    leftPct: totalPct > 0 ? Math.min(100, (remainingPct / totalPct) * 100) : 0,
    weeklyCapPct,
    weeklyUsedPct: week.used,
    weeklyRemainingPct,
    weeklyFreesAt: week.oldest ? new Date(week.oldest.getTime() + WEEK_MS) : null,
    blocked: remainingPct <= 0 ? "month" : weeklyRemainingPct <= 0 ? "week" : null,
  };
}
