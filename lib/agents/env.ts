import { devAuthEnabled, isProductionRuntime } from "@/lib/env";

/**
 * How the builder agents run in this process:
 * - "live": a real sandbox provider, the LLM proxy and the signing secret are all configured.
 * - "fake": local development only. A fake model and a fake sandbox replay a recorded run (lib/agents/replay), so the
 *   whole interface works with `pnpm dev` and no keys.
 * - "off": production without the configuration. The build pages say it is not available yet.
 */
export type AgentsMode = "live" | "fake" | "off";

const set = (key: string) => Boolean(process.env[key]?.trim());

export const DEV_PROXY_SECRET = "dev-only-insecure-agent-proxy-secret";

export function agentsMode(): AgentsMode {
  if (set("E2B_API_KEY") && set("AGENT_PROXY_SECRET") && set("LLM_PROXY_URL") && set("APPS_WORKER_URL") && set("APPS_DOMAIN")) return "live";
  return !isProductionRuntime && devAuthEnabled ? "fake" : "off";
}

/** Signs and verifies tokens and calls between the app and the two Workers. */
export function getAgentProxySecret(): string {
  const secret = process.env.AGENT_PROXY_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (isProductionRuntime) throw new Error("AGENT_PROXY_SECRET must be set to a random value of at least 32 characters in production.");
  return secret || DEV_PROXY_SECRET;
}

/**
 * Origins the run page may load in its preview frame and for screenshots: the sandbox's own preview host while the dev
 * server runs, and the apps host once the app is deployed. Empty unless the agents are live.
 */
export function agentPreviewOrigins(): string[] {
  if (agentsMode() !== "live") return [];
  const apps = appsBase();
  const deployed = apps ? [apps.mode === "path" ? `https://${apps.domain}` : `https://*.${apps.domain}`] : [];
  return ["https://*.e2b.app", ...deployed];
}

/** The base URL members' apps are served from: a subdomain domain, or the workers.dev path mode. */
export function appsBase(): { mode: "subdomain" | "path"; domain: string } | null {
  const domain = process.env.APPS_DOMAIN?.trim();
  if (!domain) return null;
  return { mode: process.env.APPS_MODE === "path" ? "path" : "subdomain", domain };
}
