"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * A time of day in the reader's own time zone (servers render in UTC). Renders nothing until hydrated,
 * so there is no flash of a wrong zone.
 */
export function LocalClock({ date, className }: { date: string; className?: string }) {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const d = new Date(date);
  return (
    <time dateTime={date} title={hydrated ? d.toLocaleString() : undefined} className={className}>
      {hydrated ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : null}
    </time>
  );
}
