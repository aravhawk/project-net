import "server-only";
import { and, asc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRequests, usageLedger } from "@/lib/db/schema";
import { MEMBER_MONTHLY_PCT, POOL_BASE_LIMIT_PCT } from "./limits";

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
  /**
   * When the rolling week has aged out enough spend to bring the member under their weekly cap, if they are over it now;
   * otherwise when the oldest charged spend ages out. Null when nothing was charged this week.
   */
  weeklyFreesAt: Date | null;
  /** Why no new run may start, or null. */
  blocked: "month" | "week" | null;
};

/** Pool percent to the percent of one member's month it represents. */
export function toMemberPct(poolPct: number, basis = MEMBER_MONTHLY_PCT): number {
  return (poolPct / basis) * 100;
}

/**
 * The member's ledger row for the month, created on first use with a base grant of MEMBER_MONTHLY_PCT, or what is left of the
 * pool's base allocation (POOL_BASE_LIMIT_PCT, the pool less the 10% reserve) when other members' grants already add up to
 * nearly all of it, possibly nothing (#22). Creation takes a lock for the month so two first uses cannot both read the same
 * total. Bonus percent is separate and never counts against the base allocation.
 */
export async function ensureLedger(db: DbOrTx, userId: string, now: Date) {
  const period = periodOf(now);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"usage-ledger:" + period}))`);
    await tx.execute(sql`
      insert into usage_ledger (user_id, period, granted_pct)
      select ${userId}::uuid, ${period}, greatest(0, least(${MEMBER_MONTHLY_PCT}::numeric, ${POOL_BASE_LIMIT_PCT}::numeric - coalesce(sum(granted_pct), 0)))
      from usage_ledger where period = ${period}
      on conflict do nothing
    `);
    const [row] = await tx.select().from(usageLedger).where(and(eq(usageLedger.userId, userId), eq(usageLedger.period, period)));
    return row;
  });
}

/**
 * The denominator for showing pool percent as a share of a member's month: the grant plus any Build Weekend bonus of the month
 * the spending happened in (the ledger row of that period; the base grant when there is none, or when it is empty). The run page,
 * its live stream and Settings > Usage all use it, so a run shows the same percentage everywhere (#42).
 */
export async function periodTotals(db: DbOrTx, userId: string, periods: string[]): Promise<(at: Date) => number> {
  const rows = periods.length === 0 ? [] : await db.select().from(usageLedger).where(and(eq(usageLedger.userId, userId), inArray(usageLedger.period, periods)));
  const totals = new Map(rows.map((r) => [r.period, r.grantedPct + r.bonusPct]));
  return (at) => {
    const total = totals.get(periodOf(at));
    return total && total > 0 ? total : MEMBER_MONTHLY_PCT;
  };
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EPSILON = 1e-9;

export async function getAllowance(db: DbOrTx, userId: string, now = new Date()): Promise<Allowance> {
  const ledger = await ensureLedger(db, userId, now);
  const charges = await db
    .select({ pct: agentRequests.usagePct, at: agentRequests.createdAt })
    .from(agentRequests)
    .where(and(eq(agentRequests.userId, userId), gte(agentRequests.createdAt, new Date(now.getTime() - WEEK_MS)), gt(agentRequests.usagePct, 0)))
    .orderBy(asc(agentRequests.createdAt));
  const weekUsed = charges.reduce((sum, c) => sum + c.pct, 0);
  const totalPct = ledger.grantedPct + ledger.bonusPct;
  const remainingPct = Math.max(0, totalPct - ledger.usedPct);
  const weeklyCapPct = totalPct / 2;
  const weeklyRemainingPct = Math.max(0, weeklyCapPct - weekUsed);
  // Over the weekly cap, the week recovers when enough of the oldest charges have aged out to bring the rest under it (a free
  // call, or the oldest charge alone, may not be enough); under it, this is when the oldest charge ages out.
  let freesAt: Date | null = charges[0] ? new Date(charges[0].at.getTime() + WEEK_MS) : null;
  if (weeklyRemainingPct <= 0) {
    let remaining = weekUsed;
    for (const c of charges) {
      remaining -= c.pct;
      if (weeklyCapPct - remaining > EPSILON) {
        freesAt = new Date(c.at.getTime() + WEEK_MS);
        break;
      }
    }
  }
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
    weeklyUsedPct: weekUsed,
    weeklyRemainingPct,
    weeklyFreesAt: freesAt,
    blocked: remainingPct <= 0 ? "month" : weeklyRemainingPct <= 0 ? "week" : null,
  };
}
