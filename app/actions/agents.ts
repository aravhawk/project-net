"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult, UserError } from "@/lib/errors";
import { agentRuns } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { agentsMode } from "@/lib/agents/env";
import { defaultSchedulerDeps } from "@/lib/agents/provider";
import { startRemix } from "@/lib/agents/remix";
import { cancelRun, createRun, getRun } from "@/lib/agents/runs";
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

/** Starts a Ship It run for the signed-in member. The run waits in line until the scheduler places it. */
export async function startShipItAction(input: { prompt: string; offPeak?: boolean }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const db = await getDb();
    const run = await createRun(db, viewer.id, { agent: "ship_it", prompt: String(input.prompt ?? ""), offPeak: input.offPeak === true });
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

/** Starts a remix of another member's project: a copy of its app at an address of your own, changed the way you describe. */
export async function startRemixAction(input: { entryId: string; prompt: string; offPeak?: boolean }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (agentsMode() === "off") throw new UserError("Builder agents are not available yet.", "unavailable");
    const entryId = z.uuid().safeParse(input.entryId);
    if (!entryId.success) throw new UserError("This project has no app to remix.", "invalid");
    const db = await getDb();
    const run = await startRemix(db, { id: viewer.id, staff: false }, { entryId: entryId.data, prompt: String(input.prompt ?? ""), offPeak: input.offPeak === true });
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
    const run = await createRun(db, viewer.id, { agent: "ship_it", prompt: String(input.prompt ?? ""), parentRunId: parent.id, entryId: parent.entryId });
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
    let run;
    if (previous.agent === "remix") {
      // The original may have changed or gone since, so a retry looks it up again instead of trusting the old run.
      const [source] = previous.parentRunId ? await db.select({ entryId: agentRuns.entryId }).from(agentRuns).where(eq(agentRuns.id, previous.parentRunId)) : [];
      const entryId = previous.remixOfEntryId ?? source?.entryId;
      if (!entryId) throw new UserError("The project you were remixing is no longer available.", "invalid");
      run = await startRemix(db, { id: viewer.id, staff: false }, { entryId, prompt: previous.prompt });
    } else {
      run = await createRun(db, viewer.id, { agent: previous.agent, prompt: previous.prompt, parentRunId: previous.parentRunId, entryId: previous.entryId });
    }
    after(async () => {
      await dispatchQueuedRuns(db, defaultSchedulerDeps());
    });
    revalidatePath("/build");
    return { runId: run.id };
  });
}
