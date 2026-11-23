/** What member code may see. Everything else, the run token and the installation token above all, stays out of its environment. */
const BASE_KEYS = ["PATH", "HOME", "LANG", "TERM", "NODE_ENV"] as const;

/** Values the runner adds for one command: the port and address of the demo, and for the demo script the browser it should use. */
export type MemberEnvExtra = Partial<Record<"PORT" | "PN_PORT_START" | "PN_PORT_END" | "CI" | "PN_DEMO_URL" | "PN_PLAYWRIGHT" | "PLAYWRIGHT_BROWSERS_PATH", string>>;

/** An environment built from an allowlist, for running the member's install and start commands and the demo script. */
export function memberEnv(extra: MemberEnvExtra = {}, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of BASE_KEYS) if (base[key] !== undefined) env[key] = base[key];
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) env[key] = value;
  return env;
}
