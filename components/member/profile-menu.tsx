"use client";

import { useState, useTransition } from "react";
import { DotsThreeIcon, ProhibitIcon } from "@phosphor-icons/react";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** Overflow menu on another member's profile: block or unblock. Blocking asks first, unblocking does not. */
export function ProfileMenu({ targetId, name, blocked }: { targetId: string; name: string; blocked: boolean }) {
  const [open, setOpen] = useState(false);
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Block {name}?</DialogTitle>
            <DialogDescription>
              You will no longer see each other&apos;s entries, comments, or notifications, and any follows between you are removed. You can unblock at any time. They are not told.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={pending} onClick={() => run(true)}>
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
