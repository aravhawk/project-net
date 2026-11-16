import type { Metadata } from "next";
import { BugReportForm } from "@/components/support/bug-report-form";
import { Page, PageHeader } from "@/components/shell/page";
import { requireActiveMember } from "@/lib/auth/viewer";
import { pick, type SearchParams } from "@/lib/feed/params";
import { bugReportDefaults } from "@/lib/support/prefill";

export const metadata: Metadata = { title: "Report a bug" };

export default async function ReportBugPage({ searchParams }: { searchParams: SearchParams }) {
  await requireActiveMember();
  const sp = await searchParams;
  const initial = bugReportDefaults({ error: pick(sp.error), provider: pick(sp.provider) });
  return (
    <Page>
      <PageHeader
        title="Report a bug"
        description="Something broken, or confusing enough to count? Tell us what happened. Reports go to the people who run the network."
      />
      <div className="px-4 sm:px-6">
        <BugReportForm initial={initial} />
      </div>
    </Page>
  );
}
