import Link from "next/link";
import type { Metadata } from "next";
import { Button } from "@/components/ui/button";
import { StatusPanel } from "@/components/feedback/status-panel";

export const metadata: Metadata = { title: "Page not found" };

/** Not found inside the member shell: the rail and tab bar stay. */
export default function AppNotFound() {
  return (
    <div className="px-4 pt-10 pb-28 sm:px-6 md:pt-16 md:pb-16">
      <StatusPanel
        label="404"
        title="This page does not exist."
        actions={
          <Button asChild variant="signal" size="lg">
            <Link href="/home">Go to home</Link>
          </Button>
        }
      >
        <p>The link may be mistyped, or the entry was removed or hidden pending review.</p>
      </StatusPanel>
    </div>
  );
}
