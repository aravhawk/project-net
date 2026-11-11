"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon } from "@phosphor-icons/react";
import { createCollectionAction } from "@/app/actions/collections";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CollectionForm } from "./collection-form";

/** "New collection" on the Saved hub. Opens the new collection once it exists. */
export function NewCollection() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <PlusIcon /> New collection
        </Button>
      </DialogTrigger>
      <DialogContent className="rounded-md">
        <DialogHeader>
          <DialogTitle className="type-display text-xl font-medium tracking-normal normal-case">New collection</DialogTitle>
          <DialogDescription>Group saved work by theme. You can add entries from any entry or feed.</DialogDescription>
        </DialogHeader>
        <CollectionForm
          submitLabel="Create"
          pendingLabel="Creating"
          onCancel={() => setOpen(false)}
          onSubmit={async (v) => {
            const res = await createCollectionAction({ name: v.name, description: v.description, visibility: v.visibility });
            if (!res.ok) return res;
            setOpen(false);
            router.push(`/saved/c/${res.data.id}`);
            return { ok: true };
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
