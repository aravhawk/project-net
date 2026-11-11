"use client";

import { useOptimistic, useTransition } from "react";
import { motion, useReducedMotion } from "motion/react";
import { BookmarkSimpleIcon, ChatCircleIcon, LightningIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import Link from "next/link";
import { cn } from "@/lib/utils";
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
  const [state, setState] = useOptimistic({ count, active });
  const [, start] = useTransition();
  const reduce = useReducedMotion();
  return (
    <button
      type="button"
      aria-pressed={state.active}
      aria-label={state.active ? "Remove signal" : "Signal this"}
      onClick={() =>
        start(async () => {
          const next = !state.active;
          setState({ active: next, count: state.count + (next ? 1 : -1) });
          const res = await signalAction(entryId, next);
          if (!res.ok) toast.error(res.error);
        })
      }
      className={cn(
        "relative z-10 inline-flex items-center gap-1.5 rounded-md font-mono tabular-nums transition-colors",
        size === "sm" ? "h-7 px-1.5 text-xs" : "h-9 px-3 text-sm border border-rule-strong",
        state.active ? "text-signal" : "text-ink-3 hover:text-ink hover:bg-paper-2",
        size === "md" && state.active && "border-signal/50 bg-signal-wash",
      )}
    >
      <motion.span
        key={String(state.active)}
        initial={reduce || !state.active ? false : { scale: 0.6, rotate: -12 }}
        animate={{ scale: 1, rotate: 0 }}
        transition={{ type: "spring", stiffness: 500, damping: 18 }}
        className="inline-flex"
      >
        <LightningIcon weight={state.active ? "fill" : "regular"} className={size === "sm" ? "size-3.5" : "size-4"} />
      </motion.span>
      <span>{state.count}</span>
      {size === "md" ? <span className="font-sans max-[420px]:sr-only">{state.active ? "Signaled" : "Signal"}</span> : null}
    </button>
  );
}

export function BookmarkButton({ entryId, active, showLabel = false }: { entryId: string; active: boolean; showLabel?: boolean }) {
  const [on, setOn] = useOptimistic(active);
  const [, start] = useTransition();
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? "Remove from saved" : "Save"}
      onClick={() =>
        start(async () => {
          setOn(!on);
          const res = await bookmarkAction(entryId, !on);
          if (!res.ok) toast.error(res.error);
          else if (!on) toast.success("Saved");
        })
      }
      className={cn(
        "relative z-10 inline-flex items-center gap-1.5 rounded-md transition-colors",
        showLabel ? "h-9 border border-rule-strong px-3 text-sm" : "h-7 px-1.5",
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
      aria-label={`${count} comments`}
      className="relative z-10 inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 font-mono text-xs tabular-nums text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink"
    >
      <ChatCircleIcon className="size-3.5" />
      {count}
    </Link>
  );
}
