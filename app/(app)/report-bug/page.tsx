import type { Metadata } from "next";
import { BugReportForm } from "@/components/support/bug-report-form";
import { Page, PageHeader } from "@/components/shell/page";
import { requireActiveMember } from "@/lib/auth/viewer";

export const metadata: Metadata = { title: "Report a bug" };

export default async function ReportBugPage() {
  await requireActiveMember();
  return (
    <Page>
      <PageHeader
        title="Report a bug"
        description="Something broken, or confusing enough to count? Tell us what happened. Reports go to the people who run the network."
      />
      <div className="px-4 sm:px-6">
        <BugReportForm />
      </div>
    </Page>
  );
}
