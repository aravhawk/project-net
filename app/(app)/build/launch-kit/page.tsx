import type { Metadata } from "next";
import { ConnectNotice, GithubConnect } from "@/components/agents/github-connect";
import { LaunchKitForm } from "@/components/agents/launch-kit-form";
import { OffPeakNote } from "@/components/agents/off-peak-note";
import { UsageMeter } from "@/components/agents/usage-meter";
import { EmptyState, Page, PageHeader } from "@/components/shell/page";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { agentsMode } from "@/lib/agents/env";
import { estimateRun } from "@/lib/agents/estimates";
import { getAllowance } from "@/lib/agents/ledger";
import { getConnection, listRepoChoices } from "@/lib/agents/launch-kit";
import { isPeak, nextOffPeak, nextPeak } from "@/lib/agents/peak";
import { getGithubClient, githubAppMode } from "@/lib/github/app";

export const metadata: Metadata = { title: "Launch Kit" };

export default async function LaunchKitPage(props: PageProps<"/build/launch-kit">) {
  const viewer = await requireActiveMember();
  const notice = (await props.searchParams).github;
  if (agentsMode() === "off" || githubAppMode() === "off") {
    return (
      <Page>
        <PageHeader title="Launch Kit" />
        <EmptyState title="Launch Kit is not available yet" body="It reads a repository you own and makes a README, a demo GIF, covers and launch posts. It is not switched on here yet." />
      </Page>
    );
  }

  const db = await getDb();
  const now = new Date();
  const [connection, allowance, estimate] = await Promise.all([getConnection(db, viewer.id), getAllowance(db, viewer.id, now), estimateRun(db, "launch_kit")]);
  const choices = connection ? await listRepoChoices(db, viewer.id, getGithubClient()).catch(() => null) : null;
  const peak = isPeak(now);
  const until = (peak ? nextOffPeak(now) : nextPeak(now)).toISOString();

  return (
    <Page wide>
      <ConnectNotice notice={typeof notice === "string" ? notice : null} />
      <PageHeader
        title="Launch Kit"
        description="Point it at a public repository you own. It reads the code and makes a README, a demo GIF, cover images and launch posts, and opens the README as a pull request only when you say so."
      />
      <div className="grid gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10">
        <div className="grid content-start gap-6">
          <GithubConnect account={connection?.accountLogin ?? null} />
          {connection && !choices ? (
            <EmptyState title="GitHub did not answer" body="Project Network could not list your repositories. Try again in a moment, or reconnect GitHub." />
          ) : null}
          {choices && choices.repos.length === 0 ? (
            <EmptyState title="No repositories shared" body="Use Change repositories above to share at least one repository with Project Network." />
          ) : null}
          {choices && choices.repos.length > 0 ? (
            <LaunchKitForm
              repos={choices.repos.map((r) => ({ fullName: r.fullName, description: r.description, pushedAt: r.pushedAt, reason: r.reason }))}
              estimate={estimate}
              peakUntil={peak ? until : null}
            />
          ) : null}
        </div>
        <aside className="grid content-start gap-4">
          <UsageMeter percentLeft={allowance.leftPct} resetsAt={allowance.resetsAt.toISOString()} />
          <OffPeakNote peak={peak} until={until} />
        </aside>
      </div>
    </Page>
  );
}
