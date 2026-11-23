"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult, UserError } from "@/lib/errors";
import { agentRuns } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { checkAppSlug } from "@/lib/agents/app-slugs";
import { slugProblem, SLUG_PROBLEM_MESSAGES } from "@/lib/agents/app-slug";
import { agentsMode } from "@/lib/agents/env";
import { rateLimit } from "@/lib/rate-limit";
import { defaultSchedulerDeps } from "@/lib/agents/provider";
import { disconnectGithub, openLaunchKitPullRequest, startLaunchKit, type LaunchKitOutputs } from "@/lib/agents/launch-kit";
import { startPortfolio } from "@/lib/agents/portfolio-run";
import { startRemix } from "@/lib/agents/remix";
import { getGithubClient } from "@/lib/github/app";
import { cancelRun, createRun, deleteRun, getRun } from "@/lib/agents/runs";
import { dispatchQueuedRuns, settleRun } from "@/lib/agents/scheduler";
import { setLifetimeTokensHidden } from "@/lib/agents/usage-summary";

/** Settings > Usage: show or hide the lifetime token count on the member's public profile. */
export async function setLifetimeTokensHiddenAction(hidden: boolean) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    await setLifetimeTokensHidden(await getDb(), viewer.id, hidden === true);
    revalidatePath("/settings/usage");
    revalidatePath("/u/" + viewer.handle);
  });
}

const NAME_MAX_CHARS = 60;

/** The name and address a member picked for an app: the name is only shown, the address (a slug) is what has to be unique. */
function readAppAddress(input: { name?: string; slug?: string }): { title?: string; appSlug: string } {
  const slug = String(input.slug ?? "").trim();
  const problem = slugProblem(slug);
  if (problem) throw new UserError(SLUG_PROBLEM_MESSAGES[problem], "invalid");
  const name = String(input.name ?? "").trim().slice(0, NAME_MAX_CHARS);
  return { appSlug: slug, ...(name ? { title: name } : {}) };
}

/** The live check on the build forms: is this address free for the signed-in member, and if not, why and what else to try. */
export async function checkAppAddressAction(slug: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const db = await getDb();
    await rateLimit(db, "appAddressCheck", viewer.id);
    return checkAppSlug(db, viewer.id, String(slug ?? "").trim().toLowerCase());
  });
}

/** Starts a Ship It run for the signed-in member. The run waits in line until the scheduler places it. */
export async function startShipItAction(input: { prompt: string; name?: string; slug: string; offPeak?: boolean }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const db = await getDb();
    const run = await createRun(db, viewer.id, { agent: "ship_it", prompt: String(input.prompt ?? ""), offPeak: input.offPeak === true, ...readAppAddress(input) });
    after(async () => {
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
    revalidatePath("/build");
    return { runId: run.id };
  });
}

export async function cancelRunAction(runId: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const db = await getDb();
    const run = await cancelRun(db, viewer.id, String(runId));
    after(async () => {
      await settleRun(db, run.id);
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
    revalidatePath("/build/" + run.id);
  });
}

/** Deletes a finished build and, for an app, takes it offline. A build that is still going must be stopped first. */
export async function deleteRunAction(runId: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const id = z.uuid().safeParse(runId);
    if (!id.success) throw new UserError("That run was not found.", "not_found");
    const db = await getDb();
    const run = await getRun(db, viewer.id, id.data);
    if (!run) throw new UserError("That run was not found.", "not_found");
    await settleRun(db, run.id);
    await deleteRun(db, viewer.id, run.id);
    revalidatePath("/build");
    revalidatePath("/settings/usage");
  });
}

/** Starts a remix of another member's project: a copy of its app at an address of your own, changed the way you describe. */
export async function startRemixAction(input: { entryId: string; prompt: string; name?: string; slug: string; offPeak?: boolean }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const entryId = z.uuid().safeParse(input.entryId);
    if (!entryId.success) throw new UserError("This project has no app to remix.", "invalid");
    const db = await getDb();
    const run = await startRemix(db, { id: viewer.id, staff: false }, { entryId: entryId.data, prompt: String(input.prompt ?? ""), offPeak: input.offPeak === true, ...readAppAddress(input) });
    after(async () => {
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
    revalidatePath("/build");
    return { runId: run.id };
  });
}

/** Asks Ship It to change a finished build ("make the timer red"). It starts from the stored source and redeploys the same address. */
export async function startEditAction(input: { runId: string; prompt: string }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const db = await getDb();
    const parent = await getRun(db, viewer.id, String(input.runId));
    if (!parent || (parent.agent !== "ship_it" && parent.agent !== "remix") || parent.status !== "done") throw new UserError("Only a finished build can be changed.", "invalid");
    const run = await createRun(db, viewer.id, { agent: "ship_it", prompt: String(input.prompt ?? ""), parentRunId: parent.id, entryId: parent.entryId, title: parent.title ?? undefined });
    after(async () => {
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
    revalidatePath("/build");
    return { runId: run.id };
  });
}

/** Starts the same request again after a build failed or was stopped, as a new run. */
export async function retryRunAction(runId: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const db = await getDb();
    const previous = await getRun(db, viewer.id, String(runId));
    if (!previous || (previous.status !== "failed" && previous.status !== "cancelled")) throw new UserError("Only a failed or stopped build can be tried again.", "invalid");
    if (previous.agent === "portfolio") {
      const options = previous.options?.portfolio;
      if (!options) throw new UserError("This run has no projects to try again.", "invalid");
      const started = await startPortfolio(db, getGithubClient(), viewer.id, options);
      after(started.launch);
      revalidatePath("/build");
      return { runId: started.run.id };
    }
    // A build that was waiting for off-peak hours when it was stopped is tried again the same way (#41).
    const offPeak = previous.options?.offPeak === true;
    let run;
    if (previous.agent === "launch_kit") {
      const kit = previous.options?.launchKit;
      if (!kit) throw new UserError("This run has no repository to try again.", "invalid");
      run = await startLaunchKit(db, getGithubClient(), viewer.id, { repo: kit.repo, outputs: kit.outputs, offPeak: offPeak });
    } else if (previous.agent === "remix") {
      // The original may have changed or gone since, so a retry looks it up again instead of trusting the old run.
      const [source] = previous.parentRunId ? await db.select({ entryId: agentRuns.entryId }).from(agentRuns).where(eq(agentRuns.id, previous.parentRunId)) : [];
      const entryId = previous.remixOfEntryId ?? source?.entryId;
      if (!entryId) throw new UserError("The project you were remixing is no longer available.", "invalid");
      run = await startRemix(db, { id: viewer.id, staff: false }, { entryId, prompt: previous.prompt, title: previous.title ?? undefined, appSlug: previous.appSlug, offPeak });
    } else {
      run = await createRun(db, viewer.id, {
        agent: previous.agent,
        prompt: previous.prompt,
        parentRunId: previous.parentRunId,
        entryId: previous.entryId,
        title: previous.title ?? undefined,
        appSlug: previous.parentRunId ? undefined : previous.appSlug,
        offPeak,
      });
    }
    after(async () => {
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
    revalidatePath("/build");
    return { runId: run.id };
  });
}

const asBool = (v: unknown) => v === true;

/** Starts Launch Kit on one of the member's own public repositories: a README, a demo GIF, covers and launch posts. */
export async function startLaunchKitAction(input: { repo: string; outputs: LaunchKitOutputs; offPeak?: boolean }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const db = await getDb();
    const outputs = { readme: asBool(input.outputs?.readme), gif: asBool(input.outputs?.gif), cover: asBool(input.outputs?.cover), posts: asBool(input.outputs?.posts) };
    const run = await startLaunchKit(db, getGithubClient(), viewer.id, { repo: String(input.repo ?? ""), outputs, offPeak: input.offPeak === true });
    after(async () => {
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
    revalidatePath("/build");
    return { runId: run.id };
  });
}

/** Drafts resume bullets, Common App activities or a science fair abstract from the member's own projects. It starts at once: a draft needs no sandbox. */
export async function startPortfolioAction(input: { format: string; entryIds: string[]; target?: string }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const entryIds = Array.isArray(input.entryIds) ? input.entryIds.filter((id): id is string => z.uuid().safeParse(id).success) : [];
    const started = await startPortfolio(await getDb(), getGithubClient(), viewer.id, { format: String(input.format ?? ""), entryIds, target: input.target ? String(input.target) : null });
    after(started.launch);
    revalidatePath("/build");
    return { runId: started.run.id };
  });
}

/** Opens the README pull request for a finished Launch Kit run, once the member asks for it. */
export async function openLaunchKitPullRequestAction(runId: string, approval?: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const result = await openLaunchKitPullRequest(await getDb(), getGithubClient(), viewer.id, String(runId), undefined, { approval: String(approval ?? "") });
    revalidatePath("/build/" + runId);
    return result;
  });
}

/** Removes the GitHub connection and the installation on the member's GitHub account. */
export async function disconnectGithubAction() {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    await disconnectGithub(await getDb(), viewer.id);
    revalidatePath("/build/launch-kit");
  });
}
