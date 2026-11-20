import { GO_BASE_URL, GO_MAX_TOKENS, GO_USER_AGENT, type ModelChoice } from "./models";

/**
 * Pure helpers for talking to OpenCode Go (OpenAI compatible) and reading what a call cost. Import-free apart from
 * models.ts, so the LLM proxy Worker uses the same code the tests cover. The Worker is the only caller of Go.
 */

export type GoTokens = { in: number; out: number; cacheRead: number; cacheWrite: number };
export type GoUsage = { tokens: GoTokens; allowance: number | null };

/** The share of the pool one request used, as Go reports it, converted to percent of the pool. */
export type AllowanceUnit = "percent" | "fraction";

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

function pick(obj: unknown, ...path: string[]): unknown {
  let cur = obj;
  for (const key of path) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/**
 * Reads token counts and the `opencode.allowance` figure from a Go response body or a final stream chunk. Tolerates the
 * OpenAI shape (prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens), the DeepSeek one
 * (prompt_cache_hit_tokens) and the Anthropic-style cache_creation_input_tokens. `in` excludes cached tokens, so the
 * four numbers add up to everything the model read and wrote.
 */
export function parseGoUsage(body: unknown): GoUsage | null {
  const usage = pick(body, "usage");
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const prompt = num(u.prompt_tokens);
  const cacheRead = num(pick(u, "prompt_tokens_details", "cached_tokens")) || num(u.prompt_cache_hit_tokens) || num(u.cache_read_input_tokens);
  const cacheWrite = num(u.cache_creation_input_tokens) || num(pick(u, "prompt_tokens_details", "cache_write_tokens"));
  const raw = [pick(body, "opencode", "allowance"), pick(u, "opencode", "allowance"), u.allowance, pick(body, "allowance")].find(
    (v) => typeof v === "number" && Number.isFinite(v) && v >= 0,
  );
  return {
    tokens: { in: Math.max(0, prompt - cacheRead - cacheWrite), out: num(u.completion_tokens), cacheRead, cacheWrite },
    allowance: typeof raw === "number" ? raw : null,
  };
}

/** Go's allowance is documented as the share of the pool; the unit is set in one place so calibration is a one line change. */
export function allowanceToPct(allowance: number, unit: AllowanceUnit = "percent"): number {
  return unit === "fraction" ? allowance * 100 : allowance;
}

/**
 * What a sandbox may ask of one call. A call has one choice (`n` is dropped) and a fixed output size: `max_tokens` is
 * always GO_MAX_TOKENS, which is a ceiling so one call cannot spend a large share of the pool, and a floor because
 * DeepSeek can spend a small budget entirely on reasoning. The LLM proxy Worker applies the same function.
 */
export function limitGoBody(body: Record<string, unknown>): Record<string, unknown> {
  const out = { ...body };
  delete out.n;
  delete out.max_completion_tokens;
  out.max_tokens = GO_MAX_TOKENS;
  return out;
}

/** Rewrites a sandbox's request (whose model is a role name) into the request sent to Go for one model choice. */
export function buildGoRequest(body: Record<string, unknown>, choice: ModelChoice): Record<string, unknown> {
  const out: Record<string, unknown> = { ...limitGoBody(body), model: choice.model, reasoning_effort: choice.effort };
  if (body.stream === true) out.stream_options = { ...(pick(body, "stream_options") as object), include_usage: true };
  return out;
}

export function goHeaders(apiKey: string, runId: string): Record<string, string> {
  return {
    authorization: `Bearer ${apiKey}`,
    "content-type": "application/json",
    "user-agent": GO_USER_AGENT,
    "x-opencode-session": runId,
  };
}

export { GO_BASE_URL };
