import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { agentRuns, users, type AgentRun } from "@/lib/db/schema";
import { launchKitSlug } from "./app-slug";
import { claimAutoSlug, reconcileAppSlug } from "./app-slugs";
import { memberMayBuild } from "./metering";
import { appsBase, getAgentProxySecret } from "./env";
import { checkRepoAccess } from "./launch-kit";
import { findRemixOrigin } from "./remix";
import { DEPLOY_TOKEN_GRACE_MINUTES, RUN_DEADLINE_GRACE_MINUTES, STEP_CAPS } from "./limits";
import type { RunnerConfig } from "./runner-config";
import { describeTenant } from "./sandbox/tenancy";
import type { SandboxProvider } from "./sandbox/types";
import { signToken } from "./signing";
import { getGithubClient, repoProblem, type GithubClient } from "@/lib/github/app";

/** A run that must not start, with a plain sentence for the member. Nothing was read or charged. */
export class RunRefused extends Error {}

export { launchKitSlug };

function runCaps(run: Pick<AgentRun, "agent" | "parentRunId">) {
  if (run.agent === "ship_it") return run.parentRunId ? STEP_CAPS.edit : STEP_CAPS.ship_it;
  if (run.agent === "portfolio") return STEP_CAPS.portfolio;
  return run.agent === "remix" ? STEP_CAPS.remix : STEP_CAPS.launch_kit;
}

/** How long a run may take before the sweep fails it, with five minutes of slack over the cap. */
export function runDeadlineMinutes(run: Pick<AgentRun, "agent" | "parentRunId">): number {
  return runCaps(run).minutes + RUN_DEADLINE_GRACE_MINUTES;
}

/** Where an app is served for people, with a trailing slash. */
export function appAddress(slug: string): string {
  const apps = appsBase();
  if (!apps) throw new Error("APPS_DOMAIN must be set to serve member apps.");
  return apps.mode === "path" ? `https://${apps.domain}/${slug}/` : `https://${slug}.${apps.domain}/`;
}

/**
 * Settles the app address of a run before any credential for it exists, and checks that the address is the owner's: the name
 * alone grants nothing, the `app_slugs` record does (lib/agents/app-slugs.ts). The check happens under the owner's row lock,
 * the lock account erasure also takes, so either the erasure sees the slug and deletes that app, or this sees the owner gone
 * (or the run stopped) and issues nothing. A run that is not running, or whose owner is not active, gets no address.
 * A new app and a remix hold the address the member chose when they started it (`createRun`), a change reuses the address of
 * the run it continues, and a Launch Kit run gets its own artifact address. `parentSlug` is the address of the app a change
 * or remix starts from.
 */
export async function claimSlug(db: Db, run: AgentRun): Promise<{ slug: string; parentSlug: string | null }> {
  const remix = run.agent === "remix";
  return db.transaction(async (tx) => {
    const [owner] = await tx.select({ status: users.status, deletionRequestedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, run.userId)).for("update");
    const [current] = await tx.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    if (!owner || !memberMayBuild(owner) || current?.status !== "running") throw new UserError("This build cannot start: the account or the run is no longer active.", "forbidden");

    let parentSlug: string | null = null;
    if (run.parentRunId) {
      const [parent] = await tx.select({ appSlug: agentRuns.appSlug, deletingAt: agentRuns.deletingAt }).from(agentRuns).where(eq(agentRuns.id, run.parentRunId));
      if (parent?.deletingAt) throw new UserError("This build cannot start: the app it continues is being deleted.", "forbidden");
      if (!parent?.appSlug) throw new Error(remix ? "The app to remix is no longer available." : "The app to change has no saved address.");
      parentSlug = parent.appSlug;
    }
    const launchKit = run.agent === "launch_kit";
    const edit = Boolean(run.parentRunId) && !remix;
    // A run queued before addresses were chosen has none yet; it gets one made from its request.
    const slug = current.appSlug ?? (launchKit ? launchKitSlug(run.id) : edit ? parentSlug! : await claimAutoSlug(tx, { text: run.title ?? run.prompt, userId: run.userId, runId: run.id }));
    if (!launchKit) {
      if (!(await reconcileAppSlug(tx, { slug, userId: run.userId, runId: run.id }))) throw new UserError("This build cannot start: its address no longer belongs to this account.", "forbidden");
    }
    if (current.appSlug) return { slug, parentSlug };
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
  input: { run: AgentRun; slot: number; provider: SandboxProvider; sandboxId: string; proxyUrl: string | null; github?: GithubClient | null },
): Promise<RunnerConfig> {
  const { run, slot, provider, sandboxId } = input;
  const appsUrl = process.env.APPS_WORKER_URL?.trim();
  if (!appsUrl) throw new Error("APPS_WORKER_URL must be set to deploy member apps.");
  if (!input.proxyUrl) throw new Error("LLM_PROXY_URL must be set to run builder agents.");
  if (run.agent === "portfolio" || run.agent === "weekend_recap") throw new Error(`${run.agent} runs do not use a sandbox.`);

  const remix = run.agent === "remix";
  const isLaunchKit = run.agent === "launch_kit";
  const { slug, parentSlug } = await claimSlug(db, run);
  // A remix may wait in line while the original is hidden or blocked, and then its saved source is no longer the remixer's to read.
  if (remix && run.parentRunId && !(await findRemixOrigin(db, run.userId, run.parentRunId))) throw new Error("The app to remix is no longer available.");

  const caps = runCaps(run);
  const deployTtl = (caps.minutes + RUN_DEADLINE_GRACE_MINUTES + DEPLOY_TOKEN_GRACE_MINUTES) * 60;
  const secret = getAgentProxySecret();
  const tenant = describeTenant(run.id, slot);
  const previewUrl = await provider.previewUrl(sandboxId, tenant.portStart).catch(() => null);
  const edit = Boolean(run.parentRunId);
  const kit = run.options?.launchKit;
  if (isLaunchKit && !kit) throw new Error("This Launch Kit run has no repository.");
  let launchKit: RunnerConfig["launchKit"] = null;
  if (kit) {
    const github = input.github === undefined ? getGithubClient() : input.github;
    if (!github) throw new Error("GitHub is not configured, so Launch Kit cannot read the repository.");
    const refused = (problem: string) => new RunRefused(`Launch Kit stopped before it read anything, because the repository changed while the run waited. ${problem}`);
    const access = await checkRepoAccess(db, github, run.userId, kit);
    if (access.problem !== null) throw refused(access.problem);
    // The token is handed out only after GitHub confirms, with that very token, that the repository is still public and shared with the
    // app; it answers null otherwise. The sandbox asks again right before it uses the token (sandbox/runner/src/clone.ts).
    const read = await github.readToken(kit.installationId, kit.repo);
    if (!read) throw refused("It is no longer public or no longer shared with Project Network.");
    const readProblem = read.repo.id !== kit.repoId ? "It is no longer the repository the run was queued for." : repoProblem(read.repo, access.account);
    if (readProblem) throw refused(readProblem);
    // A default branch that changed while the run waited is followed: nothing was read yet, so the run starts from the new one,
    // and the run keeps it as the branch its pull request would sit on.
    const branch = read.repo.defaultBranch;
    if (branch !== kit.branch) await db.update(agentRuns).set({ options: { ...run.options, launchKit: { ...kit, branch } } }).where(eq(agentRuns.id, run.id));
    launchKit = { repo: kit.repo, repoId: kit.repoId!, branch, cloneUrl: `https://github.com/${kit.repo}.git`, token: read.token, outputs: kit.outputs };
  }
  const deployToken = await signToken(secret, isLaunchKit ? "artifact" : "deploy", slug, deployTtl);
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
    source: !parentSlug || isLaunchKit ? null : { token: remix ? await signToken(secret, "source", parentSlug, deployTtl) : deployToken, slug: parentSlug },
    previewUrl,
    launchKit,
    caps,
    worker: provider.name === "fake" ? null : { user: tenant.worker },
    ports: { start: tenant.portStart, end: tenant.portEnd },
  };
}
