import { z } from "zod";
import { getDb } from "@/lib/db";
import { readSignedBody, noStore, unauthorized } from "@/lib/agents/internal-auth";
import { recordRequest, reportedPct } from "@/lib/agents/metering";
import { ROLES } from "@/lib/agents/models";
import { settleRun } from "@/lib/agents/scheduler";

export const runtime = "nodejs";

const count = z.number().int().min(0).max(50_000_000);
const schema = z.object({
  runId: z.uuid(),
  role: z.enum(ROLES),
  model: z.string().max(100),
  /** Go's opencode.allowance as reported, or null when the response had none. */
  usagePct: z.number().min(0).max(100).nullable(),
  tokens: z.object({ in: count, out: count, cacheRead: count, cacheWrite: count }),
  latencyMs: z.number().int().min(0).nullish(),
});

/** One finished model call, posted by the LLM proxy after the stream ends. */
export async function POST(req: Request) {
  const body = await readSignedBody(req);
  if (body === null) return unauthorized();
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {}
  const parsed = schema.safeParse(json);
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400, headers: noStore });
  const db = await getDb();
  const result = await recordRequest(db, { ...parsed.data, usagePct: reportedPct(parsed.data.usagePct) });
  if (!result) return Response.json({ error: "unknown run" }, { status: 404, headers: noStore });
  await settleRun(db, parsed.data.runId);
  return Response.json({ ok: true }, { headers: noStore });
}
