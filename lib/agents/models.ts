/**
 * Every model call in the product goes through a role. This file is the only place that names a provider or a model;
 * swap one here and nothing else changes (docs/agents.md section 2). Pure and import-free: the LLM proxy Worker bundles it.
 */

export const ROLES = ["plan", "build", "read", "write", "write_formal", "rescue"] as const;
export type Role = (typeof ROLES)[number];

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type ModelChoice = { model: string; effort: Effort };
export type Route = ModelChoice & { fallbacks: ModelChoice[] };

export const GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
export const GO_USER_AGENT = "projectnet-agents/1.0";
/** DeepSeek can spend a small budget entirely on reasoning, so the ceiling is generous. */
export const GO_MAX_TOKENS = 32_000;

const DEEPSEEK_MAX: ModelChoice = { model: "deepseek-v4.1-flash", effort: "max" };
const MUSE_XHIGH: ModelChoice = { model: "muse-spark-1.3-contributor", effort: "xhigh" };

export const MODEL_CONFIG: Record<Role, Route> = {
  plan: { model: "glm-5.3", effort: "high", fallbacks: [DEEPSEEK_MAX] },
  build: { model: "deepseek-v4.1-flash", effort: "high", fallbacks: [MUSE_XHIGH] },
  read: { ...MUSE_XHIGH, fallbacks: [{ model: "deepseek-v4.1-flash", effort: "high" }] },
  write: { model: "deepseek-v4.1-flash", effort: "high", fallbacks: [MUSE_XHIGH] },
  write_formal: { model: "glm-5.3", effort: "high", fallbacks: [DEEPSEEK_MAX] },
  rescue: { model: "glm-5.3", effort: "high", fallbacks: [DEEPSEEK_MAX] },
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/** The provider model, effort and fallback chain for a role. */
export function getModel(role: Role): Route {
  return MODEL_CONFIG[role];
}
