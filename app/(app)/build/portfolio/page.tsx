import type { Metadata } from "next";
import { PortfolioForm } from "@/components/agents/portfolio-form";
import { UsageMeter } from "@/components/agents/usage-meter";
import { EmptyState, Page, PageHeader } from "@/components/shell/page";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { agentsMode } from "@/lib/agents/env";
import { estimateRun } from "@/lib/agents/estimates";
import { getAllowance } from "@/lib/agents/ledger";
import { listPortfolioEntries } from "@/lib/agents/portfolio-run";

export const metadata: Metadata = { title: "Portfolio" };

export default async function PortfolioPage() {
  const viewer = await requireActiveMember();
  if (agentsMode() === "off") {
    return (
      <Page>
        <PageHeader title="Portfolio" />
        <EmptyState title="Portfolio is not available yet" body="It drafts resume bullets, Common App activities and science fair abstracts from your projects. It is not switched on here yet." />
      </Page>
    );
  }

  const db = await getDb();
  const [entries, allowance, estimate] = await Promise.all([listPortfolioEntries(db, viewer.id), getAllowance(db, viewer.id, new Date()), estimateRun(db, "portfolio")]);

  return (
    <Page wide>
      <PageHeader
        title="Portfolio"
        description="Choose up to five of your projects and a format. It drafts the lines in that format's limits, and every line links to the project, update or commit it came from."
      />
      <div className="grid gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10">
        <div className="grid content-start gap-6">
          {entries.length === 0 ? (
            <EmptyState title="Nothing to draft from yet" body="Portfolio works from projects and research you have published. Share one first, then come back." />
          ) : (
            <PortfolioForm
              entries={entries.map((e) => ({ id: e.id, kind: e.kind, title: e.title, summary: e.summary, published: e.publishedAt.toISOString().slice(0, 10) }))}
              estimate={estimate}
            />
          )}
        </div>
        <aside className="grid content-start gap-4">
          <UsageMeter percentLeft={allowance.leftPct} resetsAt={allowance.resetsAt.toISOString()} />
        </aside>
      </div>
    </Page>
  );
}
