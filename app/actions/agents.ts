"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult, UserError } from "@/lib/errors";
import { agentsMode } from "@/lib/agents/env";
import { defaultSchedulerDeps } from "@/lib/agents/provider";
import { cancelRun, createRun } from "@/lib/agents/runs";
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
