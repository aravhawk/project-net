"use client";

import { useTransition } from "react";
import { SpeakerSlashIcon, SpeakerSimpleHighIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { muteMemberAction } from "@/app/actions/mutes";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

/**
 * Menu item for the profile overflow menu (ProfileMenu): "Mute <name>" or "Unmute <name>".
 * Muting needs no confirmation because it is private and fully reversible.
 */
export function MuteMenuItem({ targetId, name, muted }: { targetId: string; name: string; muted: boolean }) {
  return (
    <DropdownMenuItem
      className="text-[13px] tracking-normal normal-case"
      onSelect={async () => {
        const res = await muteMemberAction(targetId, !muted);
        if (!res.ok) toast.error(res.error);
        else toast.success(muted ? `Unmuted ${name}` : `Muted ${name}`);
      }}
    >
      {muted ? <SpeakerSimpleHighIcon /> : <SpeakerSlashIcon />} {muted ? "Unmute" : "Mute"} {name}
    </DropdownMenuItem>
  );
}

export function UnmuteButton({ targetId, name }: { targetId: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await muteMemberAction(targetId, false);
          if (!res.ok) toast.error(res.error);
          else toast.success(`Unmuted ${name}`);
        })
      }
    >
      {pending ? "Unmuting" : "Unmute"}
    </Button>
  );
}
