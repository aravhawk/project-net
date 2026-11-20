import "server-only";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { agentRuns, type AgentRun } from "@/lib/db/schema";
import { appsBase, getAgentProxySecret } from "./env";
import { checkRepoAccess } from "./launch-kit";
import { findRemixOrigin } from "./remix";
import { STEP_CAPS } from "./limits";
import type { RunnerConfig } from "./runner-config";
import { describeTenant } from "./sandbox/tenancy";
import type { SandboxProvider } from "./sandbox/types";
import { signToken } from "./signing";
import { getGithubClient, type GithubClient } from "@/lib/github/app";

/** A run that must not start, with a plain sentence for the member. Nothing was read or charged. */
export class RunRefused extends Error {}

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

/**
 * The artifact address of a Launch Kit run: `lk-` and the whole run id without its hyphens, 35 characters. The address is
 * both the storage path and the subject of the run's tokens, so it must be unique per run; a shorter prefix of the id would
 * let two runs share files.
 */
export const launchKitSlug = (runId: string): string => `lk-${runId.replaceAll("-", "")}`;

function runCaps(run: Pick<AgentRun, "agent" | "parentRunId">) {
  if (run.agent === "ship_it") return run.parentRunId ? STEP_CAPS.edit : STEP_CAPS.ship_it;
  return run.agent === "remix" ? STEP_CAPS.remix : STEP_CAPS.launch_kit;
}

/** How long a run may take before the sweep fails it, with five minutes of slack over the cap. */
export function runDeadlineMinutes(run: Pick<AgentRun, "agent" | "parentRunId">): number {
  return runCaps(run).minutes + 5;
}

/** Where an app is served for people, with a trailing slash. */
export function appAddress(slug: string): string {
  const apps = appsBase();
  if (!apps) throw new Error("APPS_DOMAIN must be set to serve member apps.");
  return apps.mode === "path" ? `https://${apps.domain}/${slug}/` : `https://${slug}.${apps.domain}/`;
}

/**
 * The address of a run's app, saved on the run: a new app gets one from its request, a change reuses the address of the run it
 * continues, and a remix gets its own. `parentSlug` is the address of the app a change or remix starts from.
 */
export async function resolveAppSlug(db: Db, run: AgentRun): Promise<{ slug: string; parentSlug: string | null }> {
  const remix = run.agent === "remix";
  let slug = run.appSlug;
  let parentSlug: string | null = null;
  if (run.parentRunId) {
    const [parent] = await db.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, run.parentRunId));
    if (!parent?.appSlug) throw new Error(remix ? "The app to remix is no longer available." : "The app to change has no saved address.");
    parentSlug = parent.appSlug;
    if (!remix) slug = parent.appSlug;
  }
  slug ??= run.agent === "launch_kit" ? launchKitSlug(run.id) : makeAppSlug(run.prompt, run.id);
  if (run.appSlug !== slug) await db.update(agentRuns).set({ appSlug: slug }).where(eq(agentRuns.id, run.id));
  return { slug, parentSlug };
}

/**
 * What the runner needs for one run, written to the tenant's run.json (docs/agents-protocol.md). A new app gets a new
 * address; a change reuses the address of the run it continues and a token to download that app's saved source. A remix
 * starts from another app's saved source but gets an address of its own, and reads the original with a source token that
 * cannot write.
 */
export async function buildRunnerConfig(
  db: Db,
  input: { run: AgentRun; slot: number; provider: SandboxProvider; sandboxId: string; proxyUrl: string | null; github?: GithubClient | null },
): Promise<RunnerConfig> {
  const { run, slot, provider, sandboxId } = input;
  const appsUrl = process.env.APPS_WORKER_URL?.trim();
  if (!appsUrl) throw new Error("APPS_WORKER_URL must be set to deploy member apps.");
  if (!input.proxyUrl) throw new Error("LLM_PROXY_URL must be set to run builder agents.");
  if (run.agent === "portfolio" || run.agent === "weekend_recap") throw new Error(`${run.agent} runs do not use a sandbox.`);

  const remix = run.agent === "remix";
  const isLaunchKit = run.agent === "launch_kit";
  const { slug, parentSlug } = await resolveAppSlug(db, run);
  // A remix may wait in line while the original is hidden or blocked, and then its saved source is no longer the remixer's to read.
  if (remix && run.parentRunId && !(await findRemixOrigin(db, run.userId, run.parentRunId))) throw new Error("The app to remix is no longer available.");

  const secret = getAgentProxySecret();
  const tokenTtlSeconds = (runDeadlineMinutes(run) + 5) * 60;
  const tokenStartMs = run.startedAt?.getTime() ?? Date.now();
  const tenant = describeTenant(run.id, slot);
  const previewUrl = await provider.previewUrl(sandboxId, tenant.portStart).catch(() => null);
  const edit = Boolean(run.parentRunId);
  const kit = run.options?.launchKit;
  if (isLaunchKit && !kit) throw new Error("This Launch Kit run has no repository.");
  let launchKit: RunnerConfig["launchKit"] = null;
  if (kit) {
    const github = input.github === undefined ? getGithubClient() : input.github;
    if (!github) throw new Error("GitHub is not configured, so Launch Kit cannot read the repository.");
    const problem = await checkRepoAccess(db, github, run.userId, kit);
    if (problem) throw new RunRefused(`Launch Kit stopped before it read anything, because the repository changed while the run waited. ${problem}`);
    const { token } = await github.readToken(kit.installationId, kit.repo);
    launchKit = { repo: kit.repo, branch: kit.branch, cloneUrl: `https://github.com/${kit.repo}.git`, token, outputs: kit.outputs };
  }
  const deployToken = await signToken(secret, isLaunchKit ? "artifact" : "deploy", slug, tokenTtlSeconds, tokenStartMs);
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
    source: !parentSlug || isLaunchKit ? null : { token: remix ? await signToken(secret, "source", parentSlug, tokenTtlSeconds, tokenStartMs) : deployToken, slug: parentSlug },
    previewUrl,
    launchKit,
    caps: runCaps(run),
    ports: { start: tenant.portStart, end: tenant.portEnd },
  };
}
