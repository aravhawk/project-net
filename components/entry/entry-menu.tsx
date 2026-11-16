"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DotsThreeIcon, LinkSimpleIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FlagButton } from "@/components/moderation/flag-button";
import { deleteEntryAction } from "@/app/(app)/e/actions";
import { haptic } from "@/lib/haptics";

const item = "normal-case tracking-normal text-sm font-normal rounded-md";

/** Overflow menu for an entry: edit, copy link, flag, delete (with a confirmation). */
export function EntryMenu({
  entryId,
  canEdit,
  canDelete,
  canFlag,
  noun,
}: {
  entryId: string;
  canEdit: boolean;
  canDelete: boolean;
  canFlag: boolean;
  /** "project", "note", ... used in the confirmation copy. */
  noun: string;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [pending, start] = useTransition();

  async function copy() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/e/${entryId}`);
      haptic("success");
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy the link.");
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon" aria-label="More actions">
            <DotsThreeIcon weight="bold" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52 rounded-md">
          {canEdit ? (
            <DropdownMenuItem asChild className={item}>
              <Link href={`/e/${entryId}/edit`}>
                <PencilSimpleIcon /> Edit
              </Link>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem className={item} onSelect={() => void copy()}>
            <LinkSimpleIcon /> Copy link
          </DropdownMenuItem>
          {canFlag ? <FlagButton targetType="entry" targetId={entryId} variant="menu-item" /> : null}
          {canDelete ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" className={item} onSelect={() => setConfirm(true)}>
                <TrashIcon /> Delete
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={confirm} onOpenChange={(o) => !pending && setConfirm(o)}>
        <DialogContent className="rounded-md">
          <DialogHeader>
            <DialogTitle className="type-display text-xl font-medium tracking-normal normal-case">Delete this {noun}?</DialogTitle>
            <DialogDescription>
              It disappears for everyone, and its comments go with it.
              {noun === "project" ? " Updates posted to it stay on the network but lose their project." : ""} This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)} disabled={pending}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              data-haptic="heavy"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await deleteEntryAction(entryId);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success("Deleted");
                  router.push("/home");
                  router.refresh();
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
