"use client";

import { useState } from "react";
import { XIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import type { PlanView, StepState } from "@/lib/agents/run-view";
import { DrawCheck } from "./check-mark";
import { ThinkingShimmer } from "./thinking-shimmer";

/** The hairline at the top of a run: how much of the plan is finished. */
export function RunProgressBar({ value, label = "Plan progress", className }: { value: number; label?: string; className?: string }) {
  const clamped = Math.min(1, Math.max(0, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      className={cn("h-0.5 overflow-hidden bg-rule", className)}
    >
      <div className="h-full origin-left bg-signal transition-transform duration-[240ms]" style={{ transform: `scaleX(${clamped})` }} />
    </div>
  );
}

const STATE_LABEL: Record<StepState, string> = { pending: "Not started", active: "In progress", done: "Done", failed: "Failed" };

function StepMark({ n, state, animate }: { n: number; state: StepState; animate: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-px grid size-5 shrink-0 place-items-center rounded-sm border font-mono text-[11px] leading-none transition-colors",
        state === "pending" && "border-rule-strong text-ink-3",
        state === "active" && "border-signal text-signal",
        state === "done" && "border-signal bg-signal text-signal-ink",
        state === "failed" && "border-danger bg-danger-wash text-danger",
        animate && state === "done" && "pn-spring",
      )}
    >
      {state === "done" ? <DrawCheck className="size-3" strokeWidth={2.2} /> : state === "failed" ? <XIcon weight="bold" className="size-3" /> : n}
    </span>
  );
}

/**
 * The plan as a numbered checklist. The active step carries the shimmer, a finished one ticks with a springy check,
 * and a hairline progress bar sits on top. Steps already done when the list first appears (a page opened mid run) do
 * not animate; only the ones that finish while you watch. `compact` drops the progress bar and heading for a host
 * that shows its own.
 */
export function PlanChecklist({ plan, compact = false, className }: { plan: PlanView; compact?: boolean; className?: string }) {
  const [alreadyDone] = useState(() => new Set(plan.steps.filter((s) => s.state === "done").map((s) => s.id)));
  return (
    <section aria-label="Plan" className={className}>
      {compact ? null : (
        <>
          <RunProgressBar value={plan.progress} />
          <div className="mt-3 flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-medium text-ink">Plan</h3>
            <span className="type-meta">
              {plan.doneCount} of {plan.steps.length}
            </span>
          </div>
        </>
      )}
      {plan.summary ? <p className="mt-1 text-[13px] leading-snug text-ink-2">{plan.summary}</p> : null}
      <ol className="mt-2 grid">
        {plan.steps.map((step, i) => (
          <li key={step.id} aria-current={step.state === "active" ? "step" : undefined} data-state={step.state} className="flex items-start gap-3 py-1.5">
            <StepMark n={i + 1} state={step.state} animate={!alreadyDone.has(step.id)} />
            <span className={cn("min-w-0 text-[14px] leading-5", step.state === "pending" || step.state === "done" ? "text-ink-2" : "text-ink", step.state === "failed" && "text-danger")}>
              {step.state === "active" ? <ThinkingShimmer dots={false} className="text-[14px]">{step.title}</ThinkingShimmer> : step.title}
              <span className="sr-only">. {STATE_LABEL[step.state]}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
