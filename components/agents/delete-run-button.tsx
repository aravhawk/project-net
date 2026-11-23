"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { TrashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { deleteRunAction } from "@/app/actions/agents";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * Deletes a finished build after a confirmation. `app` is true for a build that made a live app: deleting it takes the app
 * offline, so the confirmation says so. `redirectTo` leaves the page of the deleted build; without it the list refreshes.
 */
export function DeleteRunButton({ runId, title, app, redirectTo, iconOnly }: { runId: string; title: string; app: boolean; redirectTo?: string; iconOnly?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <>
      {iconOnly ? (
        <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${title}`} onClick={() => setOpen(true)} className="text-ink-3 hover:text-ink">
          <TrashIcon />
        </Button>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <TrashIcon />
          Delete
        </Button>
      )}
      <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
        <DialogContent className="rounded-md">
          <DialogHeader>
            <DialogTitle className="type-display text-xl font-medium tracking-normal normal-case">Delete this build?</DialogTitle>
            <DialogDescription>
              {app
                ? "The app goes offline and its source is deleted, along with every change you asked for. A project you posted from it stays, but its live link stops working. The address is retired for good and cannot be used again. Usage it already counted stays counted."
                : "The build and its log are deleted. Usage it already counted stays counted."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Keep
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-haptic="heavy"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await deleteRunAction(runId);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  setOpen(false);
                  toast.success("Build deleted");
                  if (redirectTo) router.push(redirectTo);
                  else router.refresh();
                })
              }
            >
              {pending ? "Deleting" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
