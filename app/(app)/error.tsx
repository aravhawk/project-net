"use client";

import Link from "next/link";
import { useEffect } from "react";
import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { StatusPanel } from "@/components/feedback/status-panel";

/** Error boundary inside the member shell: the rail and tab bar stay, only the page area is replaced. */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest = (error as { digest?: string } | null)?.digest;

  return (
    <div className="px-4 pt-10 pb-28 sm:px-6 md:pt-16 md:pb-16">
      <StatusPanel
        label="Error"
        title="This page could not be shown."
        reference={digest}
        actions={
          <>
            <Button variant="signal" size="lg" data-haptic="tap" onClick={() => retry()}>
              <ArrowClockwiseIcon aria-hidden />
              Try again
            </Button>
            <Button asChild variant="ghost" size="lg">
              <Link href="/home">Go to home</Link>
            </Button>
          </>
        }
      >
        <p>
          Something failed while loading it. Try again, or go back to home.
        </p>
      </StatusPanel>
    </div>
  );
}
