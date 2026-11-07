import Link from "next/link";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Not found" };

export default function EntryNotFound() {
  return (
    <Page>
      <PageHeader title="This entry is not available" />
      <EmptyState
        title="It may have been removed, or the link is wrong"
        body="Entries can be deleted by their authors, or hidden while moderators review them."
        action={
          <Button asChild variant="outline">
            <Link href="/home">Back to home</Link>
          </Button>
        }
      />
    </Page>
  );
}
