"use client";

import { cn } from "@/lib/utils";
import { formatPercent, formatResetDate } from "@/lib/agents/format";
import { useCountUp } from "./use-count-up";

/** Below this share left the meter turns to danger. */
export const LOW_USAGE_PERCENT = 10;

/**
 * What a member has left of their month, as a share of their own allowance (0 to 100). A hairline bar in signal whose
 * fill animates when the value changes, with a tabular count that counts up or down beside it. Under 10% left the bar
 * and number take the danger tint. Never shows dollars or model names. Same shape as the invitation meter in the rail.
 */
export function UsageMeter({
  percentLeft,
  resetsAt,
  label = "Usage left",
  className,
}: {
  percentLeft: number;
  /** When the month's allowance resets: an ISO date, shown in UTC as "Resets Dec 1". */
  resetsAt?: string;
  label?: string;
  className?: string;
}) {
  const value = Math.min(100, Math.max(0, percentLeft));
  const shown = useCountUp(value);
  const low = value < LOW_USAGE_PERCENT;
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`${formatPercent(value)} left${low ? ", running low" : ""}`}
      data-low={low || undefined}
      className={cn("grid gap-2 rounded-md border border-rule px-3 py-2.5", className)}
    >
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-ink-2">{label}</span>
        <span className={cn("font-mono text-xs tabular-nums transition-colors", low ? "text-danger" : "text-ink")}>{formatPercent(shown)}</span>
      </div>
      <div aria-hidden className="h-0.5 overflow-hidden rounded-[1px] bg-rule">
        <div
          className={cn("h-full origin-left transition-[transform,background-color] duration-[240ms]", low ? "bg-danger" : "bg-signal")}
          style={{ transform: `scaleX(${value / 100})` }}
        />
      </div>
      {low || resetsAt ? (
        <div className="flex items-baseline justify-between gap-3 font-mono text-[11px] text-ink-3">
          <span className={low ? "text-danger" : undefined}>{low ? "Under 10% left" : ""}</span>
          {resetsAt ? <span>Resets {formatResetDate(resetsAt)}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
