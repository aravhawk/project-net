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

const allowanceValue = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * Reads the `opencode.allowance` figure and the token counts from a Go response body or a final stream chunk; either may be
 * missing (`tokens` is null without a usage object). This is the one reading of Go's usage: the LLM proxy Worker uses it for
 * what it reports and the app for everything else, so the two can never disagree about cached tokens (#46). It tolerates the
 * OpenAI shape (prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens), the DeepSeek one
 * (prompt_cache_hit_tokens), the Anthropic style (cache_read_input_tokens, cache_creation_input_tokens, input_tokens,
 * output_tokens) and an allowance sent as a number or a numeric string. `in` excludes cached tokens, so the four numbers add
 * up to everything the model read and wrote.
 */
export function parseGoResponse(body: unknown): { allowance: number | null; tokens: GoTokens | null } {
  const usage = pick(body, "usage");
  const u = usage && typeof usage === "object" ? (usage as Record<string, unknown>) : null;
  const allowance = [pick(body, "opencode", "allowance"), pick(body, "allowance"), pick(u, "opencode", "allowance"), u?.allowance].reduce<number | null>((found, v) => found ?? allowanceValue(v), null);
  if (!u) return { allowance, tokens: null };
  const details = pick(u, "prompt_tokens_details");
  const cacheRead = num(pick(details, "cached_tokens")) || num(u.prompt_cache_hit_tokens) || num(u.cache_read_input_tokens);
  const cacheWrite = num(pick(details, "cache_write_tokens")) || num(pick(details, "cache_creation_tokens")) || num(u.cache_creation_input_tokens);
  const input = u.prompt_tokens !== undefined ? Math.max(0, num(u.prompt_tokens) - cacheRead - cacheWrite) : num(u.input_tokens);
  return { allowance, tokens: { in: input, out: num(u.completion_tokens) || num(u.output_tokens), cacheRead, cacheWrite } };
}

/** The same reading, or null when the body has no usage object. */
export function parseGoUsage(body: unknown): GoUsage | null {
  const { allowance, tokens } = parseGoResponse(body);
  return tokens ? { tokens, allowance } : null;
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
