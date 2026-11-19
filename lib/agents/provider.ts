import "server-only";
import { getDb } from "@/lib/db";
import { recordRequest } from "./metering";
import { isRole } from "./models";
import { ingestEvents } from "./runs";
import { dispatchQueuedRuns, settleRun, type SchedulerDeps } from "./scheduler";
import { getSandboxProvider } from "./sandbox";

/**
 * The scheduler's dependencies for this process: the E2B provider when it is configured, otherwise the fake sandbox
 * whose replay feeds the same ingestion and metering the LLM proxy feeds in production, so the whole interface works
 * in development with no keys.
 */
export async function defaultSchedulerDeps(): Promise<SchedulerDeps> {
  const provider = await getSandboxProvider({
    fake: {
      onEvents: async (runId, events) => {
        const db = await getDb();
        const result = await ingestEvents(db, runId, events);
        if (!result.finished) return;
        await settleRun(db, runId);
        await dispatchQueuedRuns(db, defaultSchedulerDeps());
      },
      onUsage: async (runId, usage) => {
        if (!isRole(usage.role)) return;
        await recordRequest(await getDb(), { runId, role: usage.role, model: usage.model, usagePct: usage.usagePct, tokens: usage.tokens });
      },
    },
  });
  return { provider };
}
