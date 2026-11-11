"use client";

import { useEffect } from "react";
import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { StatusPanel } from "@/components/feedback/status-panel";

/** The console keeps its header and tabs; only the section below them is replaced. */
export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = (error as { digest?: string } | null)?.digest;
  return (
    <div className="px-4 pt-10 sm:px-6">
      <StatusPanel
        label="Error"
        title="This section could not be loaded."
        reference={digest}
        actions={
          <Button variant="signal" size="lg" onClick={() => retry()}>
            <ArrowClockwiseIcon aria-hidden />
            Try again
          </Button>
        }
      >
        <p>Nothing was changed. Try again in a moment.</p>
      </StatusPanel>
    </div>
  );
}
