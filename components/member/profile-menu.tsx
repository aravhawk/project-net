"use client";

import { useState, useTransition } from "react";
import { DotsThreeIcon, FlagIcon, ProhibitIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { blockAction } from "@/app/actions/members";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ReportMemberDialog } from "@/components/moderation/report-member";
import { MuteMenuItem } from "@/components/member/mute-controls";

/** Overflow menu on another member's profile: report, mute, block or unblock. Blocking asks first, unblocking does not. */
export function ProfileMenu({
  targetId,
  name,
  blocked,
  muted = false,
}: {
  targetId: string;
  name: string;
  blocked: boolean;
  muted?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [pending, start] = useTransition();

  const run = (on: boolean) =>
    start(async () => {
      const res = await blockAction(targetId, on);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setOpen(false);
      toast.success(on ? `Blocked ${name}` : `Unblocked ${name}`);
    });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="icon" aria-label={`More actions for ${name}`}>
            <DotsThreeIcon weight="bold" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-52">
          <DropdownMenuItem className="text-[13px] tracking-normal normal-case" onSelect={() => setReporting(true)}>
            <FlagIcon /> Report member
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {!blocked ? <MuteMenuItem targetId={targetId} name={name} muted={muted} /> : null}
          {blocked ? (
            <DropdownMenuItem className="text-[13px] tracking-normal normal-case" onSelect={() => run(false)}>
              <ProhibitIcon /> Unblock {name}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem variant="destructive" className="text-[13px] tracking-normal normal-case" onSelect={() => setOpen(true)}>
              <ProhibitIcon /> Block {name}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ReportMemberDialog open={reporting} onOpenChange={setReporting} targetId={targetId} name={name} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Block {name}?</DialogTitle>
            <DialogDescription>
              You will no longer see each other’s entries, comments, or notifications, and any follows between you are removed. You can unblock at any time. They are not told.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" data-haptic="heavy" disabled={pending} onClick={() => run(true)}>
              {pending ? "Blocking" : "Block"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function UnblockButton({ targetId, name }: { targetId: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await blockAction(targetId, false);
          if (!res.ok) toast.error(res.error);
          else toast.success(`Unblocked ${name}`);
        })
      }
    >
      {pending ? "Unblocking" : "Unblock"}
    </Button>
  );
}
