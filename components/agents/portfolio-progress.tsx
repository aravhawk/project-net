"use client";

import { Button } from "@/components/ui/button";
import type { RunView } from "@/lib/agents/run-view";
import { PlanChecklist } from "./plan-checklist";
import { ThinkingShimmer } from "./thinking-shimmer";

/**
 * What a Portfolio run shows while it works or after it fails: the plan as a checklist with the current verb. A draft
 * writes no files and starts no app, so it does not get the build surface. A finished run shows only the draft.
 */
export function PortfolioProgress({
  view,
  active,
  failed,
  pending,
  onStop,
  onRetry,
}: {
  view: RunView;
  active: boolean;
  failed: boolean;
  pending: boolean;
  onStop: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="grid gap-4 rounded-md border border-rule p-4 sm:p-5">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
        {failed ? (
          <p role="alert" className="max-w-[60ch] text-[14px] leading-relaxed text-danger">
            {view.error?.message ?? "The draft stopped before it finished."}
          </p>
        ) : (
          <ThinkingShimmer live active={active}>
            {view.verb ?? "Starting"}
          </ThinkingShimmer>
        )}
        {failed ? (
          <Button type="button" variant="signal" size="sm" onClick={onRetry} disabled={pending} data-haptic="tap">
            Try again
          </Button>
        ) : active ? (
          <Button type="button" variant="outline" size="sm" onClick={onStop} disabled={pending} data-haptic="tap">
            Stop
          </Button>
        ) : null}
      </div>
      {view.plan ? <PlanChecklist plan={view.plan} /> : null}
    </div>
  );
}
