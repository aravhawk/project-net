"use client";

import { useTransition } from "react";
import { BookmarkSimpleIcon, ChatCircleIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { SignalFace } from "./signal-face";
import { useSyncedState } from "@/lib/use-synced-state";
import { haptic } from "@/lib/haptics";
import { bookmarkAction, signalAction } from "@/app/actions/social";

/**
 * Signal: the single positive reaction. Counts are public.
 * Optimistic; reverts with a toast on failure.
 */
export function SignalButton({
  entryId,
  count,
  active,
  size = "sm",
}: {
  entryId: string;
  count: number;
  active: boolean;
  size?: "sm" | "md";
}) {
  const [liveCount, setCount] = useSyncedState(count);
  const [liveActive, setActive] = useSyncedState(active);
  const state = { count: liveCount, active: liveActive };
  const [, start] = useTransition();
  return (
    <button
      type="button"
      aria-pressed={state.active}
      aria-label={state.active ? "Remove signal" : "Signal this"}
      title={state.active ? "Signaled" : "Signal: worth people’s attention"}
      onClick={() =>
        start(async () => {
          const next = !state.active;
          haptic(next ? "success" : "selection");
          setActive(next);
          setCount(Math.max(0, state.count + (next ? 1 : -1)));
          const res = await signalAction(entryId, next);
          if (!res.ok) {
            setActive(!next);
            setCount(state.count);
            toast.error(res.error);
          }
        })
      }
      className={cn(
        "relative z-10 inline-flex items-center gap-1.5 rounded-md font-mono tabular-nums transition-[color,background-color,border-color,transform] active:scale-[0.96]",
        size === "sm" ? "h-10 min-w-10 justify-center px-2 text-xs sm:h-7 sm:min-w-0 sm:px-1.5" : "h-10 border border-rule-strong px-3 text-sm sm:h-9",
        state.active ? "text-signal" : "text-ink-3 hover:text-ink hover:bg-paper-2",
        size === "md" && state.active && "border-signal/50 bg-signal-wash",
      )}
    >
      <SignalFace active={state.active} count={state.count} large={size === "md"} />
      {size === "md" ? <span className="font-sans max-[420px]:sr-only">{state.active ? "Signaled" : "Signal"}</span> : null}
    </button>
  );
}

export function BookmarkButton({ entryId, active, showLabel = false }: { entryId: string; active: boolean; showLabel?: boolean }) {
  const [on, setOn] = useSyncedState(active);
  const [, start] = useTransition();
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? "Remove from saved" : "Save"}
      onClick={() =>
        start(async () => {
          haptic(!on ? "success" : "selection");
          setOn(!on);
          const res = await bookmarkAction(entryId, !on);
          if (!res.ok) {
            setOn(on);
            toast.error(res.error);
          } else if (!on) toast.success("Saved");
        })
      }
      className={cn(
        "relative z-10 inline-flex items-center gap-1.5 rounded-md transition-colors",
        showLabel ? "h-10 border border-rule-strong px-3 text-sm sm:h-9" : "h-10 min-w-10 justify-center px-2 sm:h-7 sm:min-w-0 sm:px-1.5",
        on ? "text-signal" : "text-ink-3 hover:bg-paper-2 hover:text-ink",
      )}
    >
      <BookmarkSimpleIcon weight={on ? "fill" : "regular"} className={showLabel ? "size-4" : "size-3.5"} />
      {showLabel ? <span className="max-[420px]:sr-only">{on ? "Saved" : "Save"}</span> : null}
    </button>
  );
}

export function CommentCount({ entryId, count }: { entryId: string; count: number }) {
  return (
    <Link
      href={`/e/${entryId}#discussion`}
      aria-label={`${count} ${count === 1 ? "comment" : "comments"}`}
      className="relative z-10 inline-flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-md px-2 font-mono text-xs tabular-nums sm:h-7 sm:min-w-0 sm:px-1.5 text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink"
    >
      <ChatCircleIcon className="size-3.5" />
      {count}
    </Link>
  );
}
