"use client";

import { useNow } from "./use-now";

function remaining(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const unit = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s");
  if (days > 0) return unit(days, "day") + (hours ? " " + unit(hours, "hour") : "");
  if (hours > 0) return unit(hours, "hour") + (mins ? " " + unit(mins, "minute") : "");
  return unit(mins, "minute");
}

/** "Building ends in 1 day 4 hours", with the moment itself in the reader's own time. Draws nothing until hydrated, so there is no wrong zone to flash. */
export function WeekendCountdown({ label, at }: { label: string; at: string }) {
  const now = useNow(true, 30_000);
  if (!now) return <p className="type-meta h-5" aria-hidden />;
  const target = new Date(at);
  const left = target.getTime() - now;
  return (
    <p className="type-meta">
      {label} {left > 0 ? "in " + remaining(left) : "now"}, {target.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
    </p>
  );
}
