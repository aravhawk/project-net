"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * The current time in epoch milliseconds, refreshed every `intervalMs` while `active`. Zero on the server and during
 * hydration (callers draw no clock until it is positive), and rounded to the interval so a render never sees two values.
 */
export function useNow(active = true, intervalMs = 1000): number {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!active) return () => {};
      const id = setInterval(onChange, intervalMs);
      return () => clearInterval(id);
    },
    [active, intervalMs],
  );
  return useSyncExternalStore(
    subscribe,
    () => Math.floor(Date.now() / intervalMs) * intervalMs,
    () => 0,
  );
}
