"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { removeCollaboratorAction } from "@/app/(app)/e/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** A collaborator can step away from a project. The owner keeps everything already posted. */
export function LeaveProject({ projectId, viewerId }: { projectId: string; viewerId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <>
      <p className="text-[13px] leading-relaxed text-ink-3">You collaborate on this project and can post updates to it.</p>
      <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setOpen(true)}>
        Leave project
      </Button>
      <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
        <DialogContent className="rounded-md">
          <DialogHeader>
            <DialogTitle className="type-display text-xl font-medium tracking-normal normal-case">Leave this project?</DialogTitle>
            <DialogDescription>
              You will no longer be able to post updates. Updates you already posted stay. The owner can add you again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Stay
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-haptic="heavy"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await removeCollaboratorAction(projectId, viewerId);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  setOpen(false);
                  toast.success("You left the project");
                  router.refresh();
                })
              }
            >
              {pending ? "Leaving" : "Leave"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
