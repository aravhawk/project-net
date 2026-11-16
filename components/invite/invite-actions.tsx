"use client";

import { useState, useTransition } from "react";
import { ProhibitIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { revokeInviteAction } from "@/app/actions/invites";
import { CopyButton } from "@/components/forms/copy-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function CopyInviteLink({ url, code }: { url: string; code: string }) {
  return <CopyButton value={url} label="Copy link" copiedMessage="Link copied" ariaLabel={`Copy link for ${code}`} className="h-10 sm:h-8" />;
}

/** Revoking returns the slot. Asks first because the code stops working at once. */
export function RevokeInvite({ inviteId, code }: { inviteId: string; code: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();

  function revoke() {
    start(async () => {
      const res = await revokeInviteAction(inviteId);
      if (res && !res.ok) {
        toast.error(res.error);
        return;
      }
      setOpen(false);
      toast.success("Invitation cancelled");
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={`Cancel ${code}`} className="h-10 sm:h-8">
          <ProhibitIcon aria-hidden /> Cancel
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel this invitation?</DialogTitle>
          <DialogDescription>
            The code <span className="font-mono text-ink">{code}</span> stops working right away, is deleted, and the slot comes back to you. Anyone who has the link will see that it is no longer valid.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Keep invitation
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" data-haptic="heavy" onClick={revoke} disabled={pending} aria-busy={pending}>
            {pending ? "Cancelling" : "Cancel invitation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
