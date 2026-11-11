import Link from "next/link";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Not found" };

export default function CollectionNotFound() {
  return (
    <Page>
      <PageHeader title="This collection is not available" />
      <EmptyState
        title="It may have been deleted, or it is private"
        body="Collections are private unless their owner shares them with members."
        action={
          <Button asChild variant="outline">
            <Link href="/saved">Back to saved</Link>
          </Button>
        }
      />
    </Page>
  );
}
