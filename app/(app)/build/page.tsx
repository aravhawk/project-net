import type { Metadata } from "next";
import { BuildForm } from "@/components/agents/build-form";
import { ExampleRun } from "@/components/agents/example-run";
import { OffPeakNote } from "@/components/agents/off-peak-note";
import { DeleteRunButton } from "@/components/agents/delete-run-button";
import { RunRow } from "@/components/agents/run-row";
import { UsageMeter } from "@/components/agents/usage-meter";
import { EmptyState, Page, PageHeader } from "@/components/shell/page";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";
import Link from "next/link";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { agentsMode, appAddressFormat } from "@/lib/agents/env";
import { estimateRun } from "@/lib/agents/estimates";
import { getAllowance, periodOf, periodTotals, toMemberPct } from "@/lib/agents/ledger";
import { isPeak, nextOffPeak, nextPeak } from "@/lib/agents/peak";
import { listRuns } from "@/lib/agents/runs";
import { githubAppMode } from "@/lib/github/app";
import { shortTime } from "@/lib/format";

export const metadata: Metadata = { title: "Build" };

export default async function BuildPage() {
  const viewer = await requireActiveMember();
  if (agentsMode() === "off") {
    return (
      <Page>
        <PageHeader title="Build" />
        <EmptyState title="Builder agents are not available yet" body="Describe an app and an agent will build and host it. It is not switched on here yet." />
      </Page>
    );
  }
  const db = await getDb();
  const now = new Date();
  const [allowance, estimate, runs] = await Promise.all([getAllowance(db, viewer.id, now), estimateRun(db, "ship_it"), listRuns(db, viewer.id)]);
  const basisFor = await periodTotals(db, viewer.id, [...new Set(runs.map((r) => periodOf(r.createdAt)))]);
  const peak = isPeak(now);
  const until = (peak ? nextOffPeak(now) : nextPeak(now)).toISOString();

  return (
    <Page wide>
      <PageHeader title="Build" description="Describe an app in a few sentences. An agent writes it, runs it and puts it online while you watch." />
      <div className="grid gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10">
        <BuildForm estimate={estimate} peakUntil={peak ? until : null} addressFormat={appAddressFormat()} />
        <aside className="grid content-start gap-4">
          <UsageMeter percentLeft={allowance.leftPct} resetsAt={allowance.resetsAt.toISOString()} />
          <OffPeakNote peak={peak} until={until} />
        </aside>
      </div>

      <section aria-labelledby="more-heading" className="mt-10">
        <h2 id="more-heading" className="type-display px-4 pb-3 text-[1.375rem] leading-tight text-ink sm:px-6">
          More agents
        </h2>
        <div className="divide-y divide-rule border-y border-rule">
          <Link href="/build/portfolio" className="flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-paper-2/60 sm:px-6">
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="text-[15px] font-medium text-ink">Portfolio</span>
              <span className="text-[13px] text-ink-2">Resume bullets, Common App activities or a science fair abstract, with every line linked to its source.</span>
            </span>
            <ArrowRightIcon className="size-4 shrink-0 text-ink-3" aria-hidden />
          </Link>
          <Link href="/build/weekends" className="flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-paper-2/60 sm:px-6">
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="text-[15px] font-medium text-ink">Build Weekends</span>
              <span className="text-[13px] text-ink-2">A theme, a weekend to build in, and a vote with the Signal. Alone or in a team room.</span>
            </span>
            <ArrowRightIcon className="size-4 shrink-0 text-ink-3" aria-hidden />
          </Link>
          {githubAppMode() !== "off" ? (
            <Link href="/build/launch-kit" className="flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-paper-2/60 sm:px-6">
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-[15px] font-medium text-ink">Launch Kit</span>
                <span className="text-[13px] text-ink-2">A README, demo GIF, covers and launch posts for a repository you own.</span>
              </span>
              <ArrowRightIcon className="size-4 shrink-0 text-ink-3" aria-hidden />
            </Link>
          ) : null}
        </div>
      </section>

      <section aria-labelledby="builds-heading" className="mt-12">
        <h2 id="builds-heading" className="type-display px-4 pb-3 text-[1.375rem] leading-tight text-ink sm:px-6">
          {runs.length ? "Your builds" : "What a build looks like"}
        </h2>
        {runs.length === 0 ? (
          <div className="grid gap-4 px-4 sm:px-6">
            <p className="max-w-[56ch] text-[15px] leading-relaxed text-ink-2">
              This is a recorded build of a study timer, played with the same screen you will use. Yours starts when you send a prompt.
            </p>
            <ExampleRun />
          </div>
        ) : (
          <div className="divide-y divide-rule border-y border-rule">
            {runs.map((run) => {
              const title = run.agent === "remix" ? `Remix: ${run.title ?? run.prompt}` : (run.title ?? run.prompt);
              return (
                <div key={run.id} className="flex items-center pr-2 sm:pr-4">
                  <RunRow
                    href={`/build/${run.id}`}
                    title={title}
                    status={run.status}
                    usagePct={run.usagePct > 0 ? toMemberPct(run.usagePct, basisFor(run.createdAt)) : null}
                    timeLabel={shortTime(run.createdAt)}
                    className="min-w-0 flex-1"
                  />
                  {run.status === "done" || run.status === "failed" || run.status === "cancelled" ? (
                    <DeleteRunButton runId={run.id} title={title} app={run.status === "done" && (run.agent === "ship_it" || run.agent === "remix")} iconOnly />
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </Page>
  );
}
