"use client";

import { useTransition } from "react";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { followAction } from "@/app/actions/members";
import { Button } from "@/components/ui/button";
import { useSyncedState } from "@/lib/use-synced-state";
import { haptic } from "@/lib/haptics";

/** Follow or unfollow. Optimistic; "Following" reads "Unfollow" on hover or focus. */
export function FollowButton({ targetId, name, following }: { targetId: string; name: string; following: boolean }) {
  const [on, setOn] = useSyncedState(following);
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant={on ? "outline" : "default"}
      aria-pressed={on}
      aria-label={on ? `Unfollow ${name}` : `Follow ${name}`}
      disabled={pending}
      className="group min-w-28"
      onClick={() =>
        start(async () => {
          const next = !on;
          haptic(next ? "success" : "selection");
          setOn(next);
          const res = await followAction(targetId, next);
          if (!res.ok) {
            setOn(!next);
            toast.error(res.error);
          }
        })
      }
    >
      {on ? (
        <>
          <span className="inline-flex items-center gap-1.5 group-hover:hidden group-focus-visible:hidden">
            <CheckIcon /> Following
          </span>
          <span className="hidden group-hover:inline group-focus-visible:inline">Unfollow</span>
        </>
      ) : (
        <>
          <PlusIcon /> Follow
        </>
      )}
    </Button>
  );
}
