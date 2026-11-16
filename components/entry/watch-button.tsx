"use client";

import { useTransition } from "react";
import { BellIcon, BellRingingIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useSyncedState } from "@/lib/use-synced-state";
import { haptic } from "@/lib/haptics";
import { watchProjectAction } from "@/app/(app)/e/actions";

/** Watch a project to be notified when it posts an update. */
export function WatchButton({ projectId, active }: { projectId: string; active: boolean }) {
  const [on, setOn] = useSyncedState(active);
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={pending}
      onClick={() =>
        start(async () => {
          haptic(!on ? "success" : "selection");
          setOn(!on);
          const res = await watchProjectAction(projectId, !on);
          if (!res.ok) {
            setOn(on);
            toast.error(res.error);
          } else toast.success(!on ? "Watching. You will be notified of updates." : "Stopped watching");
        })
      }
      className={cn(
        "inline-flex h-10 items-center gap-1.5 rounded-md border px-3 text-sm transition-colors sm:h-9",
        on ? "border-signal/50 bg-signal-wash text-signal" : "border-rule-strong text-ink-2 hover:bg-paper-2 hover:text-ink",
      )}
    >
      {on ? <BellRingingIcon weight="fill" className="size-4" /> : <BellIcon className="size-4" />}
      <span className="max-[420px]:sr-only">{on ? "Watching" : "Watch"}</span>
    </button>
  );
}
