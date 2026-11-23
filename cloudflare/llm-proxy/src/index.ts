/**
 * The LLM proxy Worker. A sandbox holds a run token (never the OpenCode Go key) and calls this Worker as if it were an
 * OpenAI endpoint. The Worker asks the app whether the run may spend, forwards the call to OpenCode Go with the key,
 * streams the answer back untouched, and reports usage and run events to the app. Web APIs only; the contract is
 * docs/agents-protocol.md.
 */

import { EVENT_KINDS } from "../../../lib/agents/events";
import { limitGoBody, parseGoResponse } from "../../../lib/agents/go-client";
import { signBody, verifyToken } from "../../../lib/agents/signing";
import { MAX_PORTFOLIO_JOB_BYTES, parsePortfolioJob, type Message } from "../../../lib/agents/portfolio";
import { ModelError, runPortfolioJob } from "../../../lib/agents/portfolio-job";

export interface Env {
  /** Secret. Sent to OpenCode Go only. */
  OPENCODE_GO_API_KEY: string;
  /** Secret. Verifies run tokens and signs calls to the app. */
  AGENT_PROXY_SECRET: string;
  /** Var. Origin of the app, for example https://theprojectnet.com. */
  PN_APP_URL: string;
  /** Var, optional. Base of OpenCode Go's OpenAI API. */
  GO_BASE_URL?: string;
  /**
   * KV namespace, optional. Holds usage reports the app could not take, by call id, until the cron trigger delivers them
   * (see `reportUsage`). Without it a report that fails twice is lost, as before.
   */
  USAGE_OUTBOX?: KvLike;
}

/** The slice of a Workers KV namespace this Worker uses, declared here so no Workers types package is needed. */
export interface KvLike {
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  get(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: { name: string }[]; list_complete: boolean; cursor?: string }>;
}

export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

export const ROLES = ["plan", "build", "read", "write", "write_formal", "rescue"] as const;
export type Role = (typeof ROLES)[number];

export const MAX_CHAT_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_EVENTS_BODY_BYTES = 256 * 1024;
export const MAX_EVENTS_PER_BATCH = 50;
export const MAX_PORTFOLIO_BODY_BYTES = MAX_PORTFOLIO_JOB_BYTES;

const DEFAULT_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
const USER_AGENT = "projectnet-agents/1.0";
const APP_CALL_TIMEOUT_MS = 10_000;
const MAX_SSE_LINE_CHARS = 1024 * 1024;
const MAX_JSON_SCAN_CHARS = 4 * 1024 * 1024;
const DELIVERY_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const PASSTHROUGH_HEADERS = ["content-type", "cache-control", "retry-after", "x-request-id"];

type Route = { model: string; effort?: string | null };
type Decision = { allowed: true; route: Route & { fallbacks: Route[] } } | { allowed: false; reason: string; message: string };
type Tokens = { in: number; out: number; cacheRead: number; cacheWrite: number };
type UsageInfo = { usagePct: number | null; tokens: Tokens };

const NO_TOKENS: Tokens = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };

function errorResponse(status: number, message: string, type: string, code: string, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: { message, type, param: null, code } }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a request body as text, or returns null as soon as it is known to exceed `max` bytes. */
async function readLimited(request: Request, max: number): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared && Number(declared) > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

function appUrl(env: Env, path: string): string {
  return `${env.PN_APP_URL.replace(/\/+$/, "")}${path}`;
}

async function postToApp(env: Env, path: string, body: string): Promise<Response> {
  return fetch(appUrl(env, path), {
    method: "POST",
    headers: { "content-type": "application/json", ...(await signBody(env.AGENT_PROXY_SECRET, body)) },
    body,
    signal: AbortSignal.timeout(APP_CALL_TIMEOUT_MS),
  });
}

async function authenticate(request: Request, env: Env): Promise<string | null> {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!match) return null;
  return verifyToken(env.AGENT_PROXY_SECRET, match[1], "run");
}

function parseRoute(value: unknown): Route | null {
  if (!isObject(value) || typeof value.model !== "string" || !value.model) return null;
  return { model: value.model, effort: typeof value.effort === "string" ? value.effort : null };
}

async function authorize(env: Env, runId: string, role: Role, callId: string): Promise<Decision | null> {
  let res: Response;
  try {
    res = await postToApp(env, "/api/agents/internal/authorize", JSON.stringify({ runId, role, callId }));
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const data: unknown = await res.json().catch(() => null);
  if (!isObject(data)) return null;
  if (data.allowed === false) {
    const message = typeof data.message === "string" && data.message ? data.message : "This run cannot make more model calls.";
    return { allowed: false, reason: typeof data.reason === "string" ? data.reason : "not_allowed", message };
  }
  if (data.allowed !== true || !isObject(data.route)) return null;
  const route = parseRoute(data.route);
  if (!route) return null;
  const rawFallbacks = Array.isArray(data.route.fallbacks) ? data.route.fallbacks : [];
  const fallbacks = rawFallbacks.map(parseRoute).filter((r): r is Route => r !== null);
  return { allowed: true, route: { ...route, fallbacks } };
}

function goUrl(env: Env): string {
  const base = (env.GO_BASE_URL || DEFAULT_GO_BASE_URL).replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

function rewriteBody(body: Record<string, unknown>, route: Route): string {
  const out: Record<string, unknown> = { ...limitGoBody(body), model: route.model };
  if (route.effort) out.reasoning_effort = route.effort;
  else delete out.reasoning_effort;
  if (body.stream === true) out.stream_options = { ...(isObject(body.stream_options) ? body.stream_options : {}), include_usage: true };
  return JSON.stringify(out);
}

/** Pulls allowance and token counts out of one chunk or one whole response, with the same reading the app uses (lib/agents/go-client.ts). Both are optional. */
const extractUsage = parseGoResponse;

/** Reads a tee'd copy of the answer and returns the last usage and allowance it carried. Never throws. */
async function collectUsage(stream: ReadableStream<Uint8Array>, sse: boolean): Promise<UsageInfo> {
  const found: UsageInfo = { usagePct: null, tokens: NO_TOKENS };
  const apply = (json: string) => {
    if (!json.includes("usage") && !json.includes("allowance")) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return;
    }
    const { allowance, tokens } = extractUsage(parsed);
    if (allowance !== null) found.usagePct = allowance;
    if (tokens) found.tokens = tokens;
  };
  const applyLine = (line: string) => {
    if (line.startsWith("data:") && line.slice(5).trim() !== "[DONE]") apply(line.slice(5));
  };

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (!sse) {
        if (buffer.length > MAX_JSON_SCAN_CHARS) return found;
        continue;
      }
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        applyLine(buffer.slice(0, newline).replace(/\r$/, ""));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
      if (buffer.length > MAX_SSE_LINE_CHARS) buffer = "";
    }
    buffer += decoder.decode();
    if (sse) applyLine(buffer.trim());
    else apply(buffer);
  } catch {
    return found;
  }
  return found;
}

const OUTBOX_PREFIX = "usage:";
/** Unsent reports are kept for as long as the app keeps the authorization that lets it charge them (AUTHORIZATION_RETENTION_DAYS). */
const OUTBOX_TTL_SECONDS = 14 * 24 * 60 * 60;
const OUTBOX_BATCH = 50;

/** Posts one usage report. True when the app has it (stored now, stored before, or a report it will never accept). */
async function postUsage(env: Env, body: string): Promise<boolean> {
  try {
    const res = await postToApp(env, "/api/agents/internal/usage", body);
    await res.body?.cancel();
    return res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429);
  } catch {
    return false;
  }
}

/**
 * Tells the app what one model call cost, as Go reported it. Two tries now; if the app or its database is down for both, the
 * report is written to the outbox under its call id and the cron trigger (`scheduled`) keeps posting it until the app takes it,
 * so a charge is never dropped and never estimated. The app stores a call id once, so a repeat is harmless.
 */
async function reportUsage(env: Env, payload: Record<string, unknown>): Promise<void> {
  const body = JSON.stringify(payload);
  for (let attempt = 0; attempt < 2; attempt++) if (await postUsage(env, body)) return;
  if (!env.USAGE_OUTBOX) {
    console.error("llm-proxy: a usage report was lost because the app did not take it and no outbox is configured", payload.runId, payload.callId);
    return;
  }
  await env.USAGE_OUTBOX.put(`${OUTBOX_PREFIX}${String(payload.runId)}:${String(payload.callId)}`, body, { expirationTtl: OUTBOX_TTL_SECONDS }).catch((err) =>
    console.error("llm-proxy: a usage report could not be queued", payload.runId, payload.callId, err),
  );
}

/** Posts the reports waiting in the outbox, oldest names first, and removes each one the app has taken. Returns how many are left behind. */
export async function flushUsageOutbox(env: Env): Promise<number> {
  if (!env.USAGE_OUTBOX || !env.AGENT_PROXY_SECRET || !env.PN_APP_URL) return 0;
  const { keys, list_complete } = await env.USAGE_OUTBOX.list({ prefix: OUTBOX_PREFIX, limit: OUTBOX_BATCH });
  let left = list_complete ? 0 : 1;
  for (const { name } of keys) {
    const body = await env.USAGE_OUTBOX.get(name);
    if (body === null) continue;
    if (await postUsage(env, body)) await env.USAGE_OUTBOX.delete(name);
    else left += 1;
  }
  return left;
}

/** Sends one call to OpenCode Go, trying each fallback model when the answer is a 429 or a server error. */
async function callUpstream(
  env: Env,
  runId: string,
  route: Route & { fallbacks: Route[] },
  body: Record<string, unknown>,
  accept: string | null,
): Promise<{ response: Response | null; used: Route }> {
  const attempts = [route, ...route.fallbacks];
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${env.OPENCODE_GO_API_KEY}`,
    "user-agent": USER_AGENT,
    "x-opencode-session": runId,
  };
  if (accept) headers.accept = accept;

  for (let i = 0; i < attempts.length; i++) {
    const last = i === attempts.length - 1;
    try {
      const res = await fetch(goUrl(env), { method: "POST", headers, body: rewriteBody(body, attempts[i]) });
      if (!last && (res.status === 429 || res.status >= 500)) {
        await res.body?.cancel();
        continue;
      }
      return { response: res, used: attempts[i] };
    } catch {
      if (last) break;
    }
  }
  return { response: null, used: route };
}

async function handleChat(request: Request, env: Env, ctx: WorkerContext, runId: string): Promise<Response> {
  const started = Date.now();
  const callId = crypto.randomUUID();
  const raw = await readLimited(request, MAX_CHAT_BODY_BYTES);
  if (raw === null) return errorResponse(413, `The request body is larger than ${MAX_CHAT_BODY_BYTES / 1024 / 1024} MB.`, "invalid_request_error", "request_too_large");

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorResponse(400, "The request body is not valid JSON.", "invalid_request_error", "invalid_json");
  }
  if (!isObject(body) || !Array.isArray(body.messages)) {
    return errorResponse(400, "The request needs a messages array.", "invalid_request_error", "invalid_messages");
  }
  const role = ROLES.find((r) => r === body.model);
  if (!role) {
    return errorResponse(400, `The model must be one of the roles: ${ROLES.join(", ")}.`, "invalid_request_error", "model_not_found");
  }

  const decision = await authorize(env, runId, role, callId);
  if (!decision) return errorResponse(502, "The budget check did not answer. Try again shortly.", "api_error", "authorize_failed");
  if (!decision.allowed) return errorResponse(402, decision.message, "insufficient_quota", decision.reason);

  const { response, used } = await callUpstream(env, runId, decision.route, body, request.headers.get("accept"));

  const report = (status: number, usage: UsageInfo) =>
    reportUsage(env, { runId, callId, role, model: used.model, usagePct: usage.usagePct, tokens: usage.tokens, latencyMs: Date.now() - started, status });

  if (!response) {
    ctx.waitUntil(report(502, { usagePct: null, tokens: NO_TOKENS }));
    return errorResponse(502, "The model provider did not answer. Try again shortly.", "api_error", "upstream_unreachable");
  }

  const out = new Headers();
  for (const name of PASSTHROUGH_HEADERS) {
    const value = response.headers.get(name);
    if (value) out.set(name, value);
  }
  if (!response.body) {
    ctx.waitUntil(report(response.status, { usagePct: null, tokens: NO_TOKENS }));
    return new Response(null, { status: response.status, headers: out });
  }

  const sse = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  const [forClient, forUsage] = response.body.tee();
  const status = response.status;
  ctx.waitUntil(collectUsage(forUsage, sse).then((usage) => report(status, usage)));
  return new Response(forClient, { status, headers: out });
}

async function handleEvents(request: Request, env: Env, runId: string): Promise<Response> {
  const raw = await readLimited(request, MAX_EVENTS_BODY_BYTES);
  if (raw === null) return errorResponse(413, `The batch is larger than ${MAX_EVENTS_BODY_BYTES / 1024} KB.`, "invalid_request_error", "request_too_large");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorResponse(400, "The request body is not valid JSON.", "invalid_request_error", "invalid_json");
  }
  const events = isObject(body) ? body.events : null;
  if (!Array.isArray(events) || events.length === 0) {
    return errorResponse(400, "The body needs a non-empty events array.", "invalid_request_error", "invalid_events");
  }
  if (events.length > MAX_EVENTS_PER_BATCH) {
    return errorResponse(413, `A batch holds at most ${MAX_EVENTS_PER_BATCH} events.`, "invalid_request_error", "too_many_events");
  }
  if (!events.every((e) => isObject(e) && typeof e.kind === "string" && (EVENT_KINDS as readonly string[]).includes(e.kind))) {
    return errorResponse(400, "Every event needs a known kind.", "invalid_request_error", "invalid_events");
  }
  const batchId = isObject(body) ? body.batchId : undefined;
  if (batchId !== undefined && !(typeof batchId === "string" && DELIVERY_ID_PATTERN.test(batchId))) {
    return errorResponse(400, "The batchId must be 8 to 64 letters, digits, hyphens or underscores.", "invalid_request_error", "invalid_batch_id");
  }
  let res: Response;
  try {
    res = await postToApp(env, `/api/agents/internal/runs/${encodeURIComponent(runId)}/events`, JSON.stringify(batchId ? { batchId, events } : { events }));
  } catch {
    return errorResponse(502, "The app did not answer. Send the batch again.", "api_error", "app_unreachable");
  }
  await res.body?.cancel();
  if (!res.ok) return errorResponse(502, "The app did not accept the batch. Send it again.", "api_error", "app_rejected");
  return new Response(null, { status: 204 });
}

/** One non-streaming model call for a Portfolio job: asks the app for the budget, calls Go, reports the cost. Returns the answer's text. */
async function completeOnce(env: Env, runId: string, role: Role, messages: Message[]): Promise<string> {
  const started = Date.now();
  const callId = crypto.randomUUID();
  const decision = await authorize(env, runId, role, callId);
  if (!decision) throw new ModelError("The budget check did not answer.", 502);
  if (!decision.allowed) throw new ModelError(decision.message, 402);
  const { response, used } = await callUpstream(env, runId, decision.route, { model: role, messages, stream: false }, null);
  const report = (status: number, usage: UsageInfo) =>
    reportUsage(env, { runId, callId, role, model: used.model, usagePct: usage.usagePct, tokens: usage.tokens, latencyMs: Date.now() - started, status });
  if (!response) {
    await report(502, { usagePct: null, tokens: NO_TOKENS });
    throw new ModelError("The model provider did not answer.", 502);
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  const { allowance, tokens } = extractUsage(parsed);
  await report(response.status, { usagePct: allowance, tokens: tokens ?? NO_TOKENS });
  if (!response.ok) throw new ModelError("The model provider answered with an error.", response.status);
  const choices = isObject(parsed) && Array.isArray(parsed.choices) ? parsed.choices : [];
  const message = isObject(choices[0]) && isObject(choices[0].message) ? choices[0].message : null;
  if (!message || typeof message.content !== "string") throw new ModelError("The model gave no answer.", 502);
  return message.content;
}

const EVENT_RETRY_DELAYS_MS = [200, 600, 1500, 3000];

/**
 * Posts one batch of a Portfolio job's events, again after a server error or a lost answer, always with the same batch id
 * so the app stores it once. Resolves true when the app already had the batch.
 */
async function postEventsBatch(env: Env, runId: string, body: string): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    let retryable = true;
    try {
      const res = await postToApp(env, `/api/agents/internal/runs/${encodeURIComponent(runId)}/events`, body);
      await res.body?.cancel();
      if (res.ok) return res.headers.get("x-pn-duplicate") === "1";
      retryable = res.status >= 500 || res.status === 429;
    } catch {}
    if (!retryable || attempt >= EVENT_RETRY_DELAYS_MS.length) throw new Error("The app did not accept the events.");
    await new Promise((resolve) => setTimeout(resolve, EVENT_RETRY_DELAYS_MS[attempt]));
  }
}

async function sendEvents(env: Env, runId: string, events: unknown[], batchId?: string, claim?: string): Promise<boolean> {
  let duplicate = false;
  for (let i = 0; i < events.length; i += MAX_EVENTS_PER_BATCH) {
    const id = batchId && (i === 0 ? batchId : `${batchId}-${i / MAX_EVENTS_PER_BATCH}`);
    const chunk = events.slice(i, i + MAX_EVENTS_PER_BATCH);
    const seen = await postEventsBatch(env, runId, JSON.stringify(id ? { batchId: id, ...(claim ? { claim } : {}), events: chunk } : { events: chunk }));
    duplicate = duplicate || seen;
  }
  return duplicate;
}

/**
 * Runs a Portfolio draft (docs/agents.md 7a: no sandbox). The app sends the member's sources, this Worker makes the model
 * call under the run's budget and posts the run's events back. The response stays open with a newline every few seconds
 * until the job ends, so the invocation lives as long as the caller is listening. The caller is the app's Netlify
 * background function (netlify/functions/portfolio-background.mts, up to 15 minutes), not a server action; `waitUntil`
 * covers a caller that hangs up, for at most 30 more seconds.
 */
async function handlePortfolio(request: Request, env: Env, ctx: WorkerContext, runId: string): Promise<Response> {
  const raw = await readLimited(request, MAX_PORTFOLIO_BODY_BYTES);
  if (raw === null) return errorResponse(413, `The request body is larger than ${MAX_PORTFOLIO_BODY_BYTES / 1024} KB.`, "invalid_request_error", "request_too_large");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorResponse(400, "The request body is not valid JSON.", "invalid_request_error", "invalid_json");
  }
  const job = parsePortfolioJob(body);
  if (!job) return errorResponse(400, "The body is not a valid Portfolio job.", "invalid_request_error", "invalid_job");

  const attempt = crypto.randomUUID();
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const beat = setInterval(() => void writer.write(new TextEncoder().encode("\n")).catch(() => undefined), 5000);
  ctx.waitUntil(
    runPortfolioJob(job, {
      complete: (messages) => completeOnce(env, runId, "write_formal", messages),
      emit: (events, batchId) => sendEvents(env, runId, events, batchId, attempt),
    }).finally(async () => {
      clearInterval(beat);
      await writer.close().catch(() => undefined);
    }),
  );
  return new Response(readable, { status: 200, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
}

const worker = {
  async fetch(request: Request, env: Env, ctx: WorkerContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/health") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return errorResponse(405, "Use GET.", "invalid_request_error", "method_not_allowed", { allow: "GET, HEAD" });
      }
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }

    if (pathname !== "/v1/chat/completions" && pathname !== "/events" && pathname !== "/portfolio") {
      return errorResponse(404, "Not found.", "invalid_request_error", "not_found");
    }
    if (request.method !== "POST") {
      return errorResponse(405, "Use POST.", "invalid_request_error", "method_not_allowed", { allow: "POST" });
    }
    if (!env.AGENT_PROXY_SECRET || !env.PN_APP_URL || (pathname !== "/events" && !env.OPENCODE_GO_API_KEY)) {
      return errorResponse(500, "The proxy is not configured.", "api_error", "not_configured");
    }

    const runId = await authenticate(request, env);
    if (!runId) return errorResponse(401, "The run token is missing, expired or not valid.", "invalid_request_error", "invalid_api_key");

    if (pathname === "/events") return handleEvents(request, env, runId);
    if (pathname === "/portfolio") return handlePortfolio(request, env, ctx, runId);
    return handleChat(request, env, ctx, runId);
  },
};

const handlers = {
  ...worker,
  /** Cron trigger: delivers usage reports the app could not take when they happened. */
  async scheduled(_controller: unknown, env: Env, ctx: WorkerContext): Promise<void> {
    ctx.waitUntil(flushUsageOutbox(env));
  },
};

export default handlers;
