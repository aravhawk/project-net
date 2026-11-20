"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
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

/** Waits a moment past the boundary, so the server has crossed it too, then refreshes the page once for that boundary. */
const REFRESH_AFTER_MS = 1500;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** "Building ends in 1 day 4 hours", with the moment itself in the reader's own time. Draws nothing until hydrated, so there is no wrong zone to flash. At the boundary the page refreshes once, so the controls follow the new phase. */
export function WeekendCountdown({ label, at }: { label: string; at: string }) {
  const router = useRouter();
  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    const wait = Math.min(Math.max(0, new Date(at).getTime() - Date.now()) + REFRESH_AFTER_MS, MAX_TIMEOUT_MS);
    const id = setTimeout(() => {
      if (refreshedFor.current === at) return;
      refreshedFor.current = at;
      router.refresh();
    }, wait);
    return () => clearTimeout(id);
  }, [at, router]);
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
