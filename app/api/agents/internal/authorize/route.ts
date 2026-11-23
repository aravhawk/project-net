import { z } from "zod";
import { getDb } from "@/lib/db";
import { readSignedBody, noStore, unauthorized } from "@/lib/agents/internal-auth";
import { DELIVERY_ID_PATTERN } from "@/lib/agents/event-schema";
import { authorizeRequest } from "@/lib/agents/metering";
import { ROLES } from "@/lib/agents/models";

export const runtime = "nodejs";

const schema = z.object({ runId: z.uuid(), role: z.enum(ROLES), callId: z.string().regex(DELIVERY_ID_PATTERN).optional() });

/** Asked by the LLM proxy before each model call: may this run spend, and on which model. */
export async function POST(req: Request) {
  const body = await readSignedBody(req);
  if (body === null) return unauthorized();
  const parsed = schema.safeParse(safeJson(body));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400, headers: noStore });
  const result = await authorizeRequest(await getDb(), parsed.data.runId, parsed.data.role, new Date(), parsed.data.callId);
  return Response.json(result, { headers: noStore });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
