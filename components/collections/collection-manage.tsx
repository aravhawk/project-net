"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { deleteCollectionAction, updateCollectionAction } from "@/app/actions/collections";
import type { CollectionVisibility } from "@/lib/collections/validation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CollectionForm } from "./collection-form";

/** Owner controls on a collection page: rename, describe, change who can see it, delete (with confirmation). */
export function CollectionManage({
  id,
  name,
  description,
  visibility,
}: {
  id: string;
  name: string;
  description: string | null;
  visibility: CollectionVisibility;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
          <PencilSimpleIcon /> Edit
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>
          <TrashIcon /> Delete
        </Button>
      </div>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="rounded-md">
          <DialogHeader>
            <DialogTitle className="type-display text-xl font-medium tracking-normal normal-case">Edit collection</DialogTitle>
            <DialogDescription>Changes apply right away.</DialogDescription>
          </DialogHeader>
          <CollectionForm
            initial={{ name, description: description ?? "", visibility }}
            submitLabel="Save"
            pendingLabel="Saving"
            onCancel={() => setEditing(false)}
            onSubmit={async (v) => {
              const res = await updateCollectionAction(id, { name: v.name, description: v.description, visibility: v.visibility });
              if (!res.ok) return res;
              setEditing(false);
              toast.success("Collection updated");
              router.refresh();
              return { ok: true };
            }}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={confirming} onOpenChange={(o) => !pending && setConfirming(o)}>
        <DialogContent className="rounded-md">
          <DialogHeader>
            <DialogTitle className="type-display text-xl font-medium tracking-normal normal-case">Delete this collection?</DialogTitle>
            <DialogDescription>
              {name} is removed for good. The entries in it stay where they are, and your saved list is not changed.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirming(false)} disabled={pending}>
              Keep it
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-haptic="heavy"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await deleteCollectionAction(id);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success("Collection deleted");
                  router.push("/saved");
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
