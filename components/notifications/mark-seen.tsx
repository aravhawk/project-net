"use client";

import { useEffect } from "react";
import { markSeenAction } from "@/app/actions/notifications";

/**
 * Marks the notifications that were rendered as unread as read, a moment after they appear, so the
 * highlight is seen first. Then nudges the shell to refresh its unread dot.
 */
export function MarkSeen({ ids }: { ids: string[] }) {
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    const t = setTimeout(async () => {
      const res = await markSeenAction(key.split(","));
      if (res.ok) window.dispatchEvent(new Event("focus"));
    }, 2500);
    return () => clearTimeout(t);
  }, [key]);
  return null;
}
