import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { eventBatchSchema } from "@/lib/agents/event-schema";
import { readSignedBody, noStore, unauthorized } from "@/lib/agents/internal-auth";
import { ingestEvents } from "@/lib/agents/runs";
import { defaultSchedulerDeps } from "@/lib/agents/provider";
import { dispatchQueuedRuns, settleRun } from "@/lib/agents/scheduler";

export const runtime = "nodejs";
export const maxDuration = 60;

/** A batch of events from a run's sandbox, forwarded by the LLM proxy. */
export async function POST(req: Request, ctx: RouteContext<"/api/agents/internal/runs/[id]/events">) {
  const body = await readSignedBody(req);
  if (body === null) return unauthorized();
  const id = z.uuid().safeParse((await ctx.params).id);
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {}
  const parsed = eventBatchSchema.safeParse(json);
  if (!id.success || !parsed.success) return Response.json({ error: "invalid" }, { status: 400, headers: noStore });
  const db = await getDb();
  const result = await ingestEvents(db, id.data, parsed.data.events, new Date(), parsed.data.batchId, parsed.data.claim);
  if (result.finished) {
    after(async () => {
      await settleRun(db, id.data);
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
  }
  return new Response(null, { status: 204, headers: result.duplicate ? { ...noStore, "x-pn-duplicate": "1" } : noStore });
}
