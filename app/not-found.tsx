import Link from "next/link";
import type { Metadata } from "next";
import { getViewer } from "@/lib/auth/viewer";
import { Wordmark } from "@/components/shell/wordmark";
import { Button } from "@/components/ui/button";
import { StatusPanel } from "@/components/feedback/status-panel";

export const metadata: Metadata = { title: "Page not found" };

/** Root 404. Members are pointed at home; visitors at the start page. */
export default async function NotFound() {
  const viewer = await getViewer().catch(() => null);
  const member = viewer?.status === "active";

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex h-16 w-full max-w-[88rem] items-center px-4 sm:px-8">
        <Wordmark href={member ? "/home" : "/"} />
      </header>
      <main className="mx-auto flex w-full max-w-[88rem] flex-1 items-center px-4 pb-24 sm:px-8">
        <StatusPanel
          label="404"
          title="This page does not exist."
          actions={
            <Button asChild variant="signal" size="lg">
              <Link href={member ? "/home" : "/"}>{member ? "Go to home" : "Go to the start"}</Link>
            </Button>
          }
        >
          <p>
            The link may be mistyped, or the page was removed. Entries that are hidden or deleted show this page too.
          </p>
        </StatusPanel>
      </main>
    </div>
  );
}
