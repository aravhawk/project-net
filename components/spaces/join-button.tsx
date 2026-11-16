"use client";

import { useTransition } from "react";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { joinSpaceAction, leaveSpaceAction } from "@/app/actions/spaces";
import { Button } from "@/components/ui/button";
import { useSyncedState } from "@/lib/use-synced-state";
import { haptic } from "@/lib/haptics";

/** Join or leave. Optimistic; reverts with a toast on failure. Joined reads "Joined", and "Leave" on hover or focus. */
export function JoinButton({ spaceId, name, joined, size = "sm" }: { spaceId: string; name: string; joined: boolean; size?: "sm" | "default" }) {
  const [on, setOn] = useSyncedState(joined);
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size={size}
      variant={on ? "outline" : "default"}
      aria-pressed={on}
      aria-label={on ? `Leave ${name}` : `Join ${name}`}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const next = !on;
          haptic(next ? "success" : "selection");
          setOn(next);
          const res = next ? await joinSpaceAction(spaceId) : await leaveSpaceAction(spaceId);
          if (!res.ok) {
            setOn(!next);
            toast.error(res.error);
          } else toast.success(next ? `Joined ${name}` : `Left ${name}`);
        })
      }
      className="group relative z-10 min-w-24"
    >
      {on ? (
        <>
          <span className="inline-flex items-center gap-1.5 group-hover:hidden group-focus-visible:hidden">
            <CheckIcon /> Joined
          </span>
          <span className="hidden group-hover:inline group-focus-visible:inline">Leave</span>
        </>
      ) : (
        <>
          <PlusIcon /> Join
        </>
      )}
    </Button>
  );
}
