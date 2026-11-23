import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getActiveApiViewer } from "@/lib/auth/api";
import { getQueueInfo, getRun, readEvents } from "@/lib/agents/runs";
import { periodOf, periodTotals, toMemberPct } from "@/lib/agents/ledger";

export const runtime = "nodejs";
export const maxDuration = 60;

const POLL_MS = 1000;
/** Each response lasts this long, then the browser's EventSource reconnects with Last-Event-ID. Stays inside the function limit. */
const WINDOW_MS = 25_000;

const idSchema = z.uuid();

/**
 * The live progress of one run, as server-sent events. `id` is the event's seq, so a reconnect resumes where it stopped.
 * Besides `event: agent` messages (a StoredAgentEvent), `event: state` carries the run's status, step count, what it has
 * used so far and, while queued, its place in line. Only the owner can read a run.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/agents/runs/[id]/events">) {
  const viewer = await getActiveApiViewer();
  if (!viewer) return Response.json({ error: "Sign in to continue." }, { status: 401 });
  const id = idSchema.safeParse((await ctx.params).id);
  const db = await getDb();
  const run = id.success ? await getRun(db, viewer.id, id.data) : null;
  const basis = run ? await periodTotals(db, viewer.id, [periodOf(run.createdAt)]) : null;
  if (!run) return Response.json({ error: "Not found." }, { status: 404 });

  const lastEventId = Number(req.headers.get("last-event-id") ?? req.nextUrl.searchParams.get("after") ?? 0);
  let after = Number.isFinite(lastEventId) && lastEventId > 0 ? lastEventId : 0;
  const encoder = new TextEncoder();
  let lastState = "";

  const stream = new ReadableStream({
    async start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      send("retry: 1500\n\n");
      const deadline = Date.now() + WINDOW_MS;
      try {
        while (!req.signal.aborted && Date.now() < deadline) {
          const current = await getRun(db, viewer.id, run.id);
          if (!current) break;
          const events = await readEvents(db, run.id, after);
          for (const e of events) {
            send(`id: ${e.seq}\nevent: agent\ndata: ${JSON.stringify(e)}\n\n`);
            after = e.seq;
          }
          const queue = await getQueueInfo(db, current);
          const state = JSON.stringify({
            status: current.status,
            stepCount: current.stepCount,
            usageMemberPct: toMemberPct(current.usagePct, basis!(current.createdAt)),
            tokens: current.tokensIn + current.tokensOut + current.tokensCacheRead + current.tokensCacheWrite,
            liveUrl: current.liveUrl,
            error: current.error,
            queue: queue && { position: queue.position, estimatedStartAt: queue.estimatedStartAt.toISOString(), highLoad: queue.highLoad, scheduledFor: queue.scheduledFor?.toISOString() ?? null },
          });
          if (state !== lastState) {
            send(`event: state\ndata: ${state}\n\n`);
            lastState = state;
          }
          const finished = current.status === "done" || current.status === "failed" || current.status === "cancelled";
          if (finished && events.length === 0) {
            send("event: end\ndata: {}\n\n");
            break;
          }
          send(": keep-alive\n\n");
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}
