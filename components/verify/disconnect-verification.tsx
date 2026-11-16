"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { disconnectVerificationAction } from "@/app/actions/verify";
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

/**
 * Disconnect a verified GitHub or ORCID account. Asks first, because the checkmark goes when it is the member's only
 * verified account. Disconnecting also frees the account to be connected to any member again, which is how one that
 * was connected to the wrong member is moved.
 */
export function DisconnectVerification({ id, label, handle }: { id: string; label: string; handle: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();

  function disconnect() {
    start(async () => {
      const res = await disconnectVerificationAction(id);
      if (res && !res.ok) {
        toast.error(res.error);
        return;
      }
      setOpen(false);
      toast.success(`${label} disconnected`);
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={`Disconnect ${label} account ${handle}`} className="h-10 sm:h-9">
          Disconnect
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Disconnect {label}?</DialogTitle>
          <DialogDescription>
            <span className="font-mono text-ink">{handle}</span> will no longer count as one of your verified accounts. If it is the only one you have connected,
            the checkmark next to your name goes away. You can connect it again at any time, to this member or another.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Keep it connected
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" data-haptic="heavy" onClick={disconnect} disabled={pending} aria-busy={pending}>
            {pending ? "Disconnecting" : `Disconnect ${label}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
