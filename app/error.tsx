"use client";

import Link from "next/link";
import { useEffect } from "react";
import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { Wordmark } from "@/components/shell/wordmark";
import { Button } from "@/components/ui/button";
import { StatusPanel } from "@/components/feedback/status-panel";

/** Error boundary for everything outside the member shell (landing, join, sign-in). */
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest = (error as { digest?: string } | null)?.digest;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex h-16 w-full max-w-[88rem] items-center px-4 sm:px-8">
        <Wordmark href="/" />
      </header>
      <main className="mx-auto flex w-full max-w-[88rem] flex-1 items-center px-4 pb-24 sm:px-8">
        <StatusPanel
          label="Error"
          title="That page did not load."
          reference={digest}
          actions={
            <>
              <Button variant="signal" size="lg" data-haptic="tap" onClick={() => retry()}>
                <ArrowClockwiseIcon aria-hidden />
                Try again
              </Button>
              <Button asChild variant="ghost" size="lg">
                <Link href="/">Go to the start</Link>
              </Button>
            </>
          }
        >
          <p>Something failed on our side. Trying again often works. If it keeps happening, come back in a few minutes.</p>
        </StatusPanel>
      </main>
    </div>
  );
}
