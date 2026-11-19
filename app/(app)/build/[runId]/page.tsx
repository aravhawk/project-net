import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { LiveRun, type LiveState } from "@/components/agents/live-run";
import { Page } from "@/components/shell/page";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toMemberPct } from "@/lib/agents/ledger";
import { loadRunPage } from "@/lib/agents/run-page";

export const metadata: Metadata = { title: "Build" };

export default async function RunPage(props: PageProps<"/build/[runId]">) {
  const viewer = await requireActiveMember();
  const id = z.uuid().safeParse((await props.params).runId);
  if (!id.success) notFound();
  const data = await loadRunPage(await getDb(), viewer.id, id.data);
  if (!data) notFound();
  const { run, parent, remixOf, view, lastSeq, queue } = data;

  const state: LiveState = {
    status: run.status,
    stepCount: run.stepCount,
    usageMemberPct: toMemberPct(run.usagePct),
    tokens: run.tokensIn + run.tokensOut + run.tokensCacheRead + run.tokensCacheWrite,
    liveUrl: run.liveUrl,
    error: run.error,
    queue: queue && { position: queue.position, estimatedStartAt: queue.estimatedStartAt.toISOString(), highLoad: queue.highLoad, scheduledFor: queue.scheduledFor?.toISOString() ?? null },
  };

  return (
    <Page wide>
      <LiveRun key={run.id} runId={run.id} title={run.title ?? run.prompt} parent={parent && { id: parent.id, title: parent.title ?? parent.prompt, liveUrl: parent.liveUrl }} remixOf={remixOf} entryId={run.entryId} initialView={view} lastSeq={lastSeq} initialState={state} />
    </Page>
  );
}
