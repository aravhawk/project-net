import { z } from "zod";
import { ARTIFACT_TYPES, TOOL_KINDS, type AgentEvent } from "./events";

const text = (max: number) => z.string().max(max);
/** Links in events end up in an iframe, anchors and stored rows: https only, so `javascript:`, `data:` and `file:` never pass. */
const httpsUrl = (max: number) => z.url({ protocol: /^https$/ }).max(max);

/** Validates events arriving from the proxy before they are stored. Limits keep one run from filling the table. */
export const agentEventSchema: z.ZodType<AgentEvent> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("plan"),
    summary: text(400).optional(),
    steps: z.array(z.object({ id: text(40), title: text(200) })).min(1).max(12),
  }),
  z.object({ kind: z.literal("step"), stepId: text(40), state: z.enum(["active", "done", "failed"]) }),
  z.object({ kind: z.literal("status"), verb: text(120) }),
  z.object({ kind: z.literal("reasoning"), id: text(60), text: text(4000), done: z.boolean().optional(), ms: z.number().int().min(0).optional() }),
  z.object({
    kind: z.literal("tool"),
    callId: text(60),
    tool: z.enum(TOOL_KINDS),
    label: text(200),
    detail: text(400).optional(),
    state: z.enum(["running", "done", "failed"]),
    durationMs: z.number().int().min(0).optional(),
    error: text(4000).optional(),
    output: text(8000).optional(),
  }),
  z.object({
    kind: z.literal("file"),
    path: text(300),
    status: z.enum(["new", "changed"]),
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    patch: text(60_000).optional(),
    content: text(60_000).optional(),
  }),
  z.object({ kind: z.literal("log"), stream: z.enum(["stdout", "stderr"]), text: text(4000) }),
  z.object({ kind: z.literal("preview"), url: httpsUrl(500), reload: z.boolean().optional() }),
  z.object({ kind: z.literal("screenshot"), url: httpsUrl(500), width: z.number().int().optional(), height: z.number().int().optional() }),
  z.object({
    kind: z.literal("artifact"),
    type: z.enum(ARTIFACT_TYPES),
    name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,59}$/),
    label: text(120).optional(),
    text: text(100_000).optional(),
    bytes: z.number().int().min(0).optional(),
    width: z.number().int().min(0).optional(),
    height: z.number().int().min(0).optional(),
  }),
  z.object({ kind: z.literal("message"), id: text(60), text: text(8000), done: z.boolean().optional() }),
  z.object({ kind: z.literal("needs_input"), question: text(600) }),
  z.object({ kind: z.literal("done"), liveUrl: httpsUrl(500).optional(), repoUrl: httpsUrl(500).optional(), summary: text(1000).optional() }),
  z.object({ kind: z.literal("error"), message: text(600), retryable: z.boolean().optional() }),
]);

export const MAX_EVENTS_PER_BATCH = 50;

/** Letters, digits, hyphens and underscores: a UUID fits. Shared with the LLM proxy Worker, which checks the same shape. */
export const DELIVERY_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const eventBatchSchema = z.object({
  /** The runner's id for this batch, sent again unchanged when it resends the batch; see ingestEvents. */
  batchId: z.string().regex(DELIVERY_ID_PATTERN).optional(),
  /** The id of the delivery attempt sending the batch; a batch stored under the same claim is acknowledged as the sender's own. */
  claim: z.string().regex(DELIVERY_ID_PATTERN).optional(),
  events: z.array(agentEventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
});
