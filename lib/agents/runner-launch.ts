import "server-only";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { agentRuns, type AgentRun } from "@/lib/db/schema";
import { appsBase, getAgentProxySecret } from "./env";
import { RUN_TOKEN_TTL_SECONDS, STEP_CAPS } from "./limits";
import type { RunnerConfig } from "./runner-config";
import { describeTenant } from "./sandbox/tenancy";
import type { SandboxProvider } from "./sandbox/types";
import { signToken } from "./signing";

/**
 * The address name of a new app: the first words of the request plus six characters of the run id, so two members who ask
 * for the same thing never share one. 3 to 39 characters of lowercase letters, digits and hyphens (the member-apps
 * Worker's rule, cloudflare/member-apps/src/slug.ts).
 */
export function makeAppSlug(prompt: string, runId: string): string {
  const words = prompt
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  const suffix = runId.replaceAll("-", "").slice(0, 6);
  return words.length >= 2 ? `${words}-${suffix}` : `app-${suffix}`;
}

/** Where an app is served for people, with a trailing slash. */
export function appAddress(slug: string): string {
  const apps = appsBase();
  if (!apps) throw new Error("APPS_DOMAIN must be set to serve member apps.");
  return apps.mode === "path" ? `https://${apps.domain}/${slug}/` : `https://${slug}.${apps.domain}/`;
}

/**
 * What the runner needs for one run, written to the tenant's run.json (docs/agents-protocol.md). A new app gets a new
 * address; a change reuses the address of the run it continues and a token to download that app's saved source.
 */
export async function buildRunnerConfig(
  db: Db,
  input: { run: AgentRun; slot: number; provider: SandboxProvider; sandboxId: string; proxyUrl: string | null },
): Promise<RunnerConfig> {
  const { run, slot, provider, sandboxId } = input;
  const appsUrl = process.env.APPS_WORKER_URL?.trim();
  if (!appsUrl) throw new Error("APPS_WORKER_URL must be set to deploy member apps.");
  if (!input.proxyUrl) throw new Error("LLM_PROXY_URL must be set to run builder agents.");
  if (run.agent === "portfolio" || run.agent === "weekend_recap") throw new Error(`${run.agent} runs do not use a sandbox.`);

  let slug = run.appSlug;
  if (run.parentRunId) {
    const [parent] = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, run.parentRunId));
    if (!parent?.appSlug) throw new Error("The app to change has no saved address.");
    slug = parent.appSlug;
  }
  slug ??= makeAppSlug(run.prompt, run.id);
  if (run.appSlug !== slug) await db.update(agentRuns).set({ appSlug: slug }).where(eq(agentRuns.id, run.id));

  const secret = getAgentProxySecret();
  const deployToken = await signToken(secret, "deploy", slug, RUN_TOKEN_TTL_SECONDS);
  const tenant = describeTenant(run.id, slot);
  const previewUrl = await provider.previewUrl(sandboxId, tenant.portStart).catch(() => null);
  const edit = Boolean(run.parentRunId);
  return {
    runId: run.id,
    agent: run.agent,
    mode: edit ? "edit" : "build",
    prompt: run.prompt,
    proxyUrl: input.proxyUrl,
    appsUrl,
    appUrl: appAddress(slug),
    slug,
    version: run.id,
    deployToken,
    source: edit ? { token: deployToken, slug } : null,
    previewUrl,
    caps: run.agent === "ship_it" ? (edit ? STEP_CAPS.edit : STEP_CAPS.ship_it) : STEP_CAPS[run.agent],
    ports: { start: tenant.portStart, end: tenant.portEnd },
  };
}
