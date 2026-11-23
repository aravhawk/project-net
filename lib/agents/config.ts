type Env = Record<string, string | undefined>;

/** The placeholder secret development falls back to. It signs nothing worth protecting, so production refuses it. */
export const DEV_PROXY_SECRET = "dev-only-insecure-agent-proxy-secret";

const set = (env: Env, key: string) => Boolean(env[key]?.trim());

/** Everything the app needs to run builder agents for real. The same five are what `agentsMode()` checks. */
export const AGENT_ENV_KEYS = ["E2B_API_KEY", "AGENT_PROXY_SECRET", "LLM_PROXY_URL", "APPS_WORKER_URL", "APPS_DOMAIN"] as const;

export type AgentEnvReport = { state: "on" | "off" | "partial" | "invalid"; problems: string[] };

/**
 * Startup check for the builder agents (lib/startup.ts). They are optional: with none of the variables set the build
 * pages say agents are not available yet, and the rest of the app is untouched. A half configuration is reported so it is
 * not mistaken for "off".
 */
export function checkAgentEnv(env: Env, options: { production?: boolean } = {}): AgentEnvReport {
  const present = AGENT_ENV_KEYS.filter((k) => set(env, k));
  if (present.length === 0) return { state: "off", problems: [] };
  const problems: string[] = [];
  const missing = AGENT_ENV_KEYS.filter((k) => !set(env, k));
  if (missing.length > 0) problems.push(`Missing ${missing.join(", ")}.`);
  const secret = env.AGENT_PROXY_SECRET?.trim();
  if (secret && secret.length < 32) problems.push("AGENT_PROXY_SECRET is too short (use 32+ random characters).");
  if (secret && options.production && secret === DEV_PROXY_SECRET) problems.push("AGENT_PROXY_SECRET is the development placeholder (use 32+ random characters).");
  for (const key of ["LLM_PROXY_URL", "APPS_WORKER_URL"] as const) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    try {
      if (new URL(raw).protocol !== "https:") problems.push(`${key} must be an https:// URL.`);
    } catch {
      problems.push(`${key} is not a valid URL.`);
    }
  }
  if (missing.length > 0) return { state: "partial", problems };
  return { state: problems.length > 0 ? "invalid" : "on", problems };
}
