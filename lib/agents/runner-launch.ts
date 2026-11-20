import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { agentRuns, users, type AgentRun } from "@/lib/db/schema";
import { appsBase, getAgentProxySecret } from "./env";
import { findRemixOrigin } from "./remix";
import { DEPLOY_TOKEN_GRACE_MINUTES, RUN_DEADLINE_GRACE_MINUTES, STEP_CAPS } from "./limits";
import type { RunnerConfig } from "./runner-config";
import { describeTenant } from "./sandbox/tenancy";
import type { SandboxProvider } from "./sandbox/types";
import { signToken } from "./signing";

/**
 * The address name of a new app: up to six letters or digits from the first word of the request, a hyphen and the whole run
 * id as 32 hex digits, so two apps never share a name (an address is also the authority to deploy to it, so a clash would
 * share an app between members). 39 characters at most, which is the member-apps Worker's limit
 * (cloudflare/member-apps/src/slug.ts). An edit keeps the name of the app it changes.
 */
export function makeAppSlug(prompt: string, runId: string): string {
  const word = prompt
    .toLowerCase()
    .normalize("NFKD")
    .split(/[^a-z0-9]+/)
    .find((w) => w.length >= 2);
  return `${word ? word.slice(0, 6) : "app"}-${runId.replaceAll("-", "").toLowerCase()}`;
}

/** Where an app is served for people, with a trailing slash. */
export function appAddress(slug: string): string {
  const apps = appsBase();
  if (!apps) throw new Error("APPS_DOMAIN must be set to serve member apps.");
  return apps.mode === "path" ? `https://${apps.domain}/${slug}/` : `https://${slug}.${apps.domain}/`;
}

/**
 * Records the app address of a run before any credential for it exists. The claim happens under the owner's row lock, the
 * lock account erasure also takes, so either the erasure sees the slug and deletes that app, or this sees the owner gone
 * (or the run stopped) and issues nothing. A run that is not running, or whose owner is not active, gets no address.
 * A new app gets one from its request, a change reuses the address of the run it continues, and a remix gets its own.
 * `parentSlug` is the address of the app a change or remix starts from.
 */
export async function claimSlug(db: Db, run: AgentRun): Promise<{ slug: string; parentSlug: string | null }> {
  const remix = run.agent === "remix";
  return db.transaction(async (tx) => {
    const [owner] = await tx.select({ status: users.status }).from(users).where(eq(users.id, run.userId)).for("update");
    const [current] = await tx.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    if (owner?.status !== "active" || current?.status !== "running") throw new UserError("This build cannot start: the account or the run is no longer active.", "forbidden");

    let parentSlug: string | null = null;
    if (run.parentRunId) {
      const [parent] = await tx.select({ appSlug: agentRuns.appSlug }).from(agentRuns).where(eq(agentRuns.id, run.parentRunId));
      if (!parent?.appSlug) throw new Error(remix ? "The app to remix is no longer available." : "The app to change has no saved address.");
      parentSlug = parent.appSlug;
    }
    if (current.appSlug) return { slug: current.appSlug, parentSlug };

    const slug = run.parentRunId && !remix ? parentSlug! : makeAppSlug(run.prompt, run.id);
    const claimed = await tx.update(agentRuns).set({ appSlug: slug }).where(and(eq(agentRuns.id, run.id), isNull(agentRuns.appSlug), eq(agentRuns.status, "running"))).returning({ id: agentRuns.id });
    if (claimed.length === 0) throw new UserError("This build cannot start: the account or the run is no longer active.", "forbidden");
    return { slug, parentSlug };
  });
}

/**
 * What the runner needs for one run, written to the tenant's run.json (docs/agents-protocol.md). A new app gets a new
 * address; a change reuses the address of the run it continues and a token to download that app's saved source. A remix
 * starts from another app's saved source but gets an address of its own, and reads the original with a source token that
 * cannot write.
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

  const remix = run.agent === "remix";
  const { slug, parentSlug } = await claimSlug(db, run);
  // A remix may wait in line while the original is hidden or blocked, and then its saved source is no longer the remixer's to read.
  if (remix && run.parentRunId && !(await findRemixOrigin(db, run.userId, run.parentRunId))) throw new Error("The app to remix is no longer available.");

  const caps = run.agent === "ship_it" ? (run.parentRunId ? STEP_CAPS.edit : STEP_CAPS.ship_it) : STEP_CAPS[run.agent];
  const deployTtl = (caps.minutes + RUN_DEADLINE_GRACE_MINUTES + DEPLOY_TOKEN_GRACE_MINUTES) * 60;
  const deployToken = await signToken(getAgentProxySecret(), "deploy", slug, deployTtl);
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
    source: !parentSlug ? null : remix ? { token: await signToken(getAgentProxySecret(), "source", parentSlug, deployTtl), slug: parentSlug } : { token: deployToken, slug: parentSlug },
    previewUrl,
    caps,
    ports: { start: tenant.portStart, end: tenant.portEnd },
  };
}
