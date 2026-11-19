"use client";

import { useSyncExternalStore } from "react";
import { PEAK_WINDOWS } from "@/lib/agents/peak";

const subscribe = () => () => {};
const fmt = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/**
 * The peak windows in the reader's own time zone. The windows are fixed in UTC (lib/agents/peak.ts), so the day they fall
 * on can differ from the reader's; today's date is used to place the clock times, and the note says the days.
 */
export function PeakHours() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const now = new Date();
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return (
    <div className="grid gap-2 text-[15px] text-ink-2">
      <ul className="grid gap-1 font-mono text-[13px] text-ink">
        {PEAK_WINDOWS.map(([from, to]) => (
          <li key={from} className="min-h-5">
            {hydrated ? `${fmt(new Date(day + from * 3_600_000))} to ${fmt(new Date(day + to * 3_600_000))}` : null}
          </li>
        ))}
      </ul>
      <p className="text-[14px] leading-relaxed">
        Builds in these windows use about twice as much of your month. They are fixed in UTC, which is 7 to 10 PM Sunday to Thursday and midnight to 4 AM Monday to Friday in Central Standard Time.
        Anything that is not urgent can wait for off-peak hours.
      </p>
    </div>
  );
}
