import Link from "next/link";
import { Button } from "@/components/ui/button";
import { StatusPanel } from "@/components/feedback/status-panel";

export default function ModMemberNotFound() {
  return (
    <div className="px-4 pt-10 sm:px-6">
      <StatusPanel
        label="Member"
        title="No member with that handle."
        actions={
          <Button asChild variant="signal" size="lg">
            <Link href="/mod/members">Search members</Link>
          </Button>
        }
      >
        <p>The handle may be mistyped. Search by name or email instead.</p>
      </StatusPanel>
    </div>
  );
}
