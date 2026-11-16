"use client";

import { useId, useRef, useState } from "react";
import { FolderSimplePlusIcon, LockSimpleIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { COLLECTION_LIMITS } from "@/lib/collections/validation";
import type { CollectionChoice } from "@/lib/collections/service";
import {
  createCollectionWithEntryAction,
  listCollectionChoicesAction,
  setCollectionEntryAction,
} from "@/app/actions/collections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type Load = { state: "idle" } | { state: "loading" } | { state: "error"; message: string } | { state: "ready"; choices: CollectionChoice[] };

/**
 * "Add to collection": a small popover with one checkbox per collection and an inline field to start a new one.
 * Saving to the bookmark list stays a separate one tap action. Collections load when the popover opens.
 * `variant="icon"` is the compact feed row control, `variant="button"` carries a label on the entry page.
 */
export function CollectionPicker({ entryId, variant = "icon" }: { entryId: string; variant?: "icon" | "button" }) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: "idle" });
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  async function fetchChoices() {
    setLoad({ state: "loading" });
    try {
      const res = await listCollectionChoicesAction(entryId);
      setLoad(res.ok ? { state: "ready", choices: res.data } : { state: "error", message: res.error });
    } catch {
      setLoad({ state: "error", message: "Collections could not be loaded." });
    }
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next && load.state !== "ready" && load.state !== "loading") void fetchChoices();
  }

  function patch(id: string, has: boolean) {
    setLoad((l) => (l.state === "ready" ? { state: "ready", choices: l.choices.map((c) => (c.id === id ? { ...c, has } : c)) } : l));
  }

  async function toggle(choice: CollectionChoice) {
    if (busy.has(choice.id)) return;
    const next = !choice.has;
    patch(choice.id, next);
    setBusy((b) => new Set(b).add(choice.id));
    const res = await setCollectionEntryAction(choice.id, entryId, next);
    setBusy((b) => {
      const copy = new Set(b);
      copy.delete(choice.id);
      return copy;
    });
    if (!res.ok) {
      patch(choice.id, !next);
      toast.error(res.error);
      return;
    }
    setAnnounce(next ? `Added to ${choice.name}.` : `Removed from ${choice.name}.`);
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (creating) return;
    if (!name.trim()) {
      setFormError("Give the collection a name.");
      inputRef.current?.focus();
      return;
    }
    setCreating(true);
    setFormError(null);
    const res = await createCollectionWithEntryAction(entryId, name);
    setCreating(false);
    if (!res.ok) {
      setFormError(res.error);
      return;
    }
    const created: CollectionChoice = { id: res.data.id, name: name.replace(/\s+/g, " ").trim(), visibility: "private", has: true };
    setLoad((l) => ({ state: "ready", choices: [created, ...(l.state === "ready" ? l.choices : [])] }));
    setAnnounce(`Created ${created.name} and added this entry.`);
    setName("");
  }

  const choices = load.state === "ready" ? load.choices : [];

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        {variant === "button" ? (
          <button
            type="button"
            aria-label="Add to collection"
            className="relative z-10 inline-flex h-10 items-center gap-1.5 rounded-md border border-rule-strong px-3 text-sm text-ink-2 sm:h-9 transition-colors hover:bg-paper-2 hover:text-ink aria-expanded:bg-paper-2"
          >
            <FolderSimplePlusIcon className="size-4" />
            <span className="max-[640px]:sr-only">Collect</span>
          </button>
        ) : (
          <button
            type="button"
            aria-label="Add to collection"
            className="relative z-10 inline-flex h-10 min-w-10 items-center justify-center rounded-md px-2 text-ink-3 transition-colors sm:h-7 sm:min-w-0 sm:px-1.5 hover:bg-paper-2 hover:text-ink aria-expanded:bg-paper-2 aria-expanded:text-ink"
          >
            <FolderSimplePlusIcon className="size-3.5" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={12}
        aria-label="Add to collection"
        className="w-[min(20rem,calc(100vw-1.5rem))] gap-0 rounded-md border border-rule bg-popover p-0 shadow-paper ring-0"
      >
        <p className="px-3 pt-3 pb-2 text-[13px] font-medium text-ink">Add to collection</p>

        <div className="max-h-60 overflow-y-auto border-y border-rule" aria-busy={load.state === "loading"}>
          {load.state === "loading" || load.state === "idle" ? (
            <div role="status" aria-label="Loading collections" className="grid gap-2 p-3">
              <div className="h-5 w-2/3 animate-pulse rounded-sm bg-paper-3" />
              <div className="h-5 w-1/2 animate-pulse rounded-sm bg-paper-3" />
            </div>
          ) : load.state === "error" ? (
            <div className="grid justify-items-start gap-2 p-3">
              <p role="alert" className="text-[13px] text-danger">
                {load.message}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => void fetchChoices()}>
                Try again
              </Button>
            </div>
          ) : choices.length === 0 ? (
            <p className="p-3 text-[13px] leading-relaxed text-ink-3">No collections yet. Name your first one below.</p>
          ) : (
            <ul>
              {choices.map((c) => {
                const id = `${uid}-${c.id}`;
                return (
                  <li key={c.id}>
                    <label
                      htmlFor={id}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm text-ink transition-colors hover:bg-paper-2 sm:min-h-10",
                        busy.has(c.id) && "opacity-70",
                      )}
                    >
                      <input
                        id={id}
                        type="checkbox"
                        checked={c.has}
                        onChange={() => void toggle(c)}
                        data-haptic="selection"
                        className="size-4 shrink-0 accent-signal"
                      />
                      <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      {c.visibility === "private" ? (
                        <LockSimpleIcon aria-hidden className="size-3.5 shrink-0 text-ink-3" />
                      ) : (
                        <UsersThreeIcon aria-hidden className="size-3.5 shrink-0 text-ink-3" />
                      )}
                      <span className="sr-only">{c.visibility === "private" ? "Private" : "Visible to members"}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <form onSubmit={create} noValidate className="grid gap-1.5 p-3">
          <label htmlFor={`${uid}-new`} className="sr-only">
            New collection name
          </label>
          <div className="flex gap-2">
            <Input
              ref={inputRef}
              id={`${uid}-new`}
              value={name}
              maxLength={COLLECTION_LIMITS.name + 20}
              onChange={(e) => {
                setName(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="New collection"
              autoComplete="off"
              aria-invalid={formError ? true : undefined}
              aria-describedby={formError ? `${uid}-err` : undefined}
              className="h-9 min-w-0 flex-1 text-base sm:text-sm"
            />
            <Button type="submit" variant="outline" size="default" disabled={creating || !name.trim()}>
              {creating ? "Adding" : "Create"}
            </Button>
          </div>
          {formError ? (
            <p id={`${uid}-err`} role="alert" className="text-[13px] text-danger">
              {formError}
            </p>
          ) : null}
        </form>
        <span role="status" aria-live="polite" className="sr-only">
          {announce}
        </span>
      </PopoverContent>
    </Popover>
  );
}
