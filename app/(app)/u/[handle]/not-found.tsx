import Link from "next/link";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/ssr";
import { Page, EmptyState } from "@/components/shell/page";
import { Button } from "@/components/ui/button";

export default function MemberNotFound() {
  return (
    <Page>
      <div className="pt-10">
        <EmptyState
          icon={<MagnifyingGlassIcon />}
          title="No member with that handle"
          body="The handle may be misspelled, or the member is not available. Search by name or handle to find them."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/search">Search members</Link>
            </Button>
          }
        />
      </div>
    </Page>
  );
}
