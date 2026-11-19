import "server-only";
import { and, desc, eq, gt } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRuns } from "@/lib/db/schema";
import { toMemberPct } from "./ledger";
import { DEFAULT_ESTIMATES } from "./limits";

export type RunEstimate = { lowPct: number; highPct: number; fromData: boolean };

/**
 * What a run of this kind usually uses, in percent of the member's own month: the median to the 90th percentile of the
 * last 100 finished runs once there are ten, otherwise the starting figures in limits.ts. After the run the exact
 * amount is shown, so this is only ever a range.
 */
export async function estimateRun(db: DbOrTx, agent: keyof typeof DEFAULT_ESTIMATES): Promise<RunEstimate> {
  const rows = await db
    .select({ pct: agentRuns.usagePct })
    .from(agentRuns)
    .where(and(eq(agentRuns.agent, agent), eq(agentRuns.status, "done"), gt(agentRuns.usagePct, 0)))
    .orderBy(desc(agentRuns.finishedAt))
    .limit(100);
  if (rows.length < 10) return { lowPct: DEFAULT_ESTIMATES[agent].low, highPct: DEFAULT_ESTIMATES[agent].high, fromData: false };
  const sorted = rows.map((r) => toMemberPct(r.pct)).sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  const lowPct = Math.max(1, Math.round(at(0.5)));
  return { lowPct, highPct: Math.max(lowPct + 1, Math.round(at(0.9))), fromData: true };
}
