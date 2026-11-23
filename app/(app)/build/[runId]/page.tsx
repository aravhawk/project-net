import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { LiveRun, type LiveState } from "@/components/agents/live-run";
import { Page } from "@/components/shell/page";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { periodOf, periodTotals, toMemberPct } from "@/lib/agents/ledger";
import { isPendingPr, loadReadmeComparison, signReadmePreview } from "@/lib/agents/launch-kit";
import { loadRunPage } from "@/lib/agents/run-page";
import { boundedUnifiedDiff } from "@/lib/agents/replay/diff";
import { getGithubClient } from "@/lib/github/app";
import type { ReadmeDiff } from "@/components/agents/launch-kit-results";

export const metadata: Metadata = { title: "Build" };

export default async function RunPage(props: PageProps<"/build/[runId]">) {
  const viewer = await requireActiveMember();
  const id = z.uuid().safeParse((await props.params).runId);
  if (!id.success) notFound();
  const db = await getDb();
  const data = await loadRunPage(db, viewer.id, id.data);
  if (!data) notFound();
  const { run, parent, remixOf, view, lastSeq, queue } = data;

  const kit = run.agent === "launch_kit" ? run.options?.launchKit : undefined;
  let launchKit: { repo: string; prUrl: string | null; readme: ReadmeDiff | null } | null = null;
  if (kit) {
    const comparison = run.status === "done" ? await loadReadmeComparison(await getDb(), getGithubClient(), run, view.artifacts) : null;
    const readme = !comparison
      ? null
      : comparison.unavailable
        ? { unavailable: comparison.unavailable }
        : {
            path: comparison.path,
            diff: boundedUnifiedDiff(comparison.path, comparison.before, comparison.after),
            after: comparison.after,
            isNew: comparison.before === null,
            approval: signReadmePreview(run.id, comparison),
          };
    launchKit = { repo: kit.repo, prUrl: isPendingPr(run.prUrl) ? null : run.prUrl, readme };
  }

  const state: LiveState = {
    status: run.status,
    stepCount: run.stepCount,
    usageMemberPct: toMemberPct(run.usagePct, (await periodTotals(db, viewer.id, [periodOf(run.createdAt)]))(run.createdAt)),
    tokens: run.tokensIn + run.tokensOut + run.tokensCacheRead + run.tokensCacheWrite,
    liveUrl: run.liveUrl,
    error: run.error,
    queue: queue && { position: queue.position, estimatedStartAt: queue.estimatedStartAt.toISOString(), highLoad: queue.highLoad, scheduledFor: queue.scheduledFor?.toISOString() ?? null },
  };

  return (
    <Page wide>
      <LiveRun key={run.id} runId={run.id} title={run.title ?? run.prompt} parent={parent && { id: parent.id, title: parent.title ?? parent.prompt, liveUrl: parent.liveUrl }} remixOf={remixOf} entryId={run.entryId} launchKit={launchKit} portfolio={run.agent === "portfolio" ? { target: run.options?.portfolio?.target ?? null } : null} initialView={view} lastSeq={lastSeq} initialState={state} />
    </Page>
  );
}
