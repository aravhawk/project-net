import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/ssr";
import { z } from "zod";
import { OffPeakNote } from "@/components/agents/off-peak-note";
import { RemixForm } from "@/components/agents/remix-form";
import { UsageMeter } from "@/components/agents/usage-meter";
import { MemberName } from "@/components/member/member-name";
import { Button } from "@/components/ui/button";
import { EmptyState, Page, PageHeader } from "@/components/shell/page";
import { isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { agentsMode, appAddressFormat } from "@/lib/agents/env";
import { estimateRun } from "@/lib/agents/estimates";
import { getAllowance } from "@/lib/agents/ledger";
import { isPeak, nextOffPeak, nextPeak } from "@/lib/agents/peak";
import { findRemixSource } from "@/lib/agents/remix";
import { hydrateEntryCards } from "@/lib/entries/cards";

export const metadata: Metadata = { title: "Remix" };

export default async function RemixPage(props: PageProps<"/build/remix/[entryId]">) {
  const viewer = await requireActiveMember();
  const entryId = z.uuid().safeParse((await props.params).entryId);
  if (!entryId.success) notFound();
  if (agentsMode() === "off") {
    return (
      <Page>
        <PageHeader title="Remix" />
        <EmptyState title="Builder agents are not available yet" body="Remixing copies a project's app and changes it for you. It is not switched on here yet." />
      </Page>
    );
  }

  const db = await getDb();
  const now = new Date();
  const source = await findRemixSource(db, { id: viewer.id, staff: isStaff(viewer) }, entryId.data);
  if (!source) {
    return (
      <Page>
        <PageHeader title="Remix" />
        <EmptyState
          title="This project has no app to remix"
          body="Only projects built with Ship It can be remixed, and the project has to be published and still there."
          action={
            <Button asChild variant="outline">
              <Link href={`/e/${entryId.data}`}>Back to the project</Link>
            </Button>
          }
        />
      </Page>
    );
  }

  const [[card], allowance, estimate] = await Promise.all([hydrateEntryCards(db, [source.entryId], viewer.id), getAllowance(db, viewer.id, now), estimateRun(db, "remix")]);
  const peak = isPeak(now);
  const until = (peak ? nextOffPeak(now) : nextPeak(now)).toISOString();

  return (
    <Page wide>
      <PageHeader title={`Remix ${source.title ?? "this project"}`} description="You get your own copy of the app at an address of your own, changed the way you describe. The original stays as it is, and yours says where it came from." />
      <div className="grid gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10">
        <div className="grid content-start gap-6">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-rule px-4 py-3">
            <div className="grid min-w-0 gap-0.5">
              <Link href={`/e/${source.entryId}`} className="truncate text-[15px] font-medium text-ink underline-offset-4 hover:underline">
                {source.title ?? "Untitled project"}
              </Link>
              {card ? (
                <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-3">
                  <span>By</span>
                  <MemberName member={card.author} showHandle={false} />
                </p>
              ) : null}
            </div>
            {source.liveUrl?.startsWith("https://") ? (
              <Button asChild variant="outline" size="sm">
                <a href={source.liveUrl} target="_blank" rel="noopener noreferrer">
                  Try the original
                  <ArrowUpRightIcon aria-hidden />
                </a>
              </Button>
            ) : null}
          </div>
          <RemixForm entryId={source.entryId} defaultName={`${source.title ?? "Untitled project"} remix`} estimate={estimate} peakUntil={peak ? until : null} addressFormat={appAddressFormat()} />
        </div>
        <aside className="grid content-start gap-4">
          <UsageMeter percentLeft={allowance.leftPct} resetsAt={allowance.resetsAt.toISOString()} />
          <OffPeakNote peak={peak} until={until} />
        </aside>
      </div>
    </Page>
  );
}
