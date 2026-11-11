"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setCollectionEntryAction } from "@/app/actions/collections";

/** Owner only, inside a collection's entry rows. Removing can be undone until the page is left. */
export function RemoveFromCollection({ collectionId, entryId }: { collectionId: string; entryId: string }) {
  const [removed, setRemoved] = useState(false);
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await setCollectionEntryAction(collectionId, entryId, removed);
          if (!res.ok) toast.error(res.error);
          else setRemoved(!removed);
        })
      }
      className="relative z-10 mr-1 inline-flex h-7 items-center rounded-md px-1.5 text-xs text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink disabled:opacity-50"
    >
      {removed ? "Removed. Undo" : "Remove"}
    </button>
  );
}
