"use client";

import { useId, useState, useTransition } from "react";
import { ArchiveIcon, ArrowCounterClockwiseIcon, PencilSimpleIcon, PlusIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { createSpaceAction, setSpaceArchivedAction, updateSpaceAction } from "@/app/actions/admin";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { plural } from "@/lib/format";
import { cn } from "@/lib/utils";

export type AdminSpaceRow = {
  id: string;
  slug: string;
  name: string;
  description: string;
  position: number;
  archived: boolean;
  members: number;
  entries: number;
};

const NAME_MAX = 60; // mirrors lib/admin/spaces.ts (server-only module)
const DESC_MAX = 400;
const dialogTitle = "type-display pr-10 text-[1.375rem] font-medium tracking-normal normal-case";

export function NewSpaceButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden /> New space
      </Button>
      {open ? <SpaceDialog mode="create" onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function SpaceRow({ space }: { space: AdminSpaceRow }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [pending, start] = useTransition();

  function setArchived(archived: boolean) {
    start(async () => {
      const res = await setSpaceArchivedAction(space.id, archived);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setConfirm(false);
      toast.success(archived ? `${space.name} archived` : `${space.name} restored`);
    });
  }

  return (
    <li className={cn("grid gap-x-8 gap-y-3 px-4 py-5 sm:px-6 md:grid-cols-[minmax(0,1fr)_auto] md:items-start", space.archived && "bg-paper-2/40")}>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className={cn("text-[17px] font-medium text-ink", space.archived && "text-ink-2")}>{space.name}</h3>
          <p className="font-mono text-[13px] text-ink-3">/s/{space.slug}</p>
          {space.archived ? <span className="text-[13px] text-ink-3">Archived</span> : null}
        </div>
        {space.description ? <p className="max-w-[62ch] text-[15px] leading-relaxed text-ink-2">{space.description}</p> : null}
        <p className="type-meta flex flex-wrap gap-x-4">
          <span>Position {space.position}</span>
          <span>{plural(space.members, "member")}</span>
          <span>{plural(space.entries, "entry", "entries")}</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
          <PencilSimpleIcon aria-hidden /> Edit
        </Button>
        {space.archived ? (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setArchived(false)}>
            {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : <ArrowCounterClockwiseIcon aria-hidden />} Restore
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(true)}>
            <ArchiveIcon aria-hidden /> Archive
          </Button>
        )}
      </div>

      {editing ? <SpaceDialog mode="edit" space={space} onClose={() => setEditing(false)} /> : null}

      <Dialog open={confirm} onOpenChange={(o) => !pending && setConfirm(o)}>
        <DialogContent className="rounded-md">
          <DialogHeader>
            <DialogTitle className={dialogTitle}>Archive {space.name}?</DialogTitle>
            <DialogDescription>
              It leaves the spaces list and can’t be joined or chosen for new entries. Existing entries stay where they are. You can restore it at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirm(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" data-haptic="heavy" onClick={() => setArchived(true)} disabled={pending}>
              {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null} Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

function SpaceDialog({ mode, space, onClose }: { mode: "create" | "edit"; space?: AdminSpaceRow; onClose: () => void }) {
  const uid = useId();
  const [name, setName] = useState(space?.name ?? "");
  const [description, setDescription] = useState(space?.description ?? "");
  const [position, setPosition] = useState(space ? String(space.position) : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (name.trim().length < 2) {
      setError("Name the space in at least 2 characters.");
      return;
    }
    const pos = position.trim() === "" ? undefined : Number(position);
    if (pos !== undefined && (!Number.isInteger(pos) || pos < 0 || pos > 9999)) {
      setError("Position is a whole number from 0 to 9999.");
      return;
    }
    setError(null);
    start(async () => {
      const input = { name, description, position: pos };
      const res = mode === "create" ? await createSpaceAction(input) : await updateSpaceAction(space!.id, input);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.success(mode === "create" ? "Space created" : "Space updated");
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !pending && !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md sm:max-w-lg">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle className={dialogTitle}>{mode === "create" ? "New space" : `Edit ${space?.name}`}</DialogTitle>
            <DialogDescription>
              {mode === "create"
                ? "The address is made from the name and can’t be changed afterwards."
                : `The address /s/${space?.slug} is fixed. Everything else can change.`}
            </DialogDescription>
          </DialogHeader>
          <Field label="Name" htmlFor={`${uid}-name`}>
            <Input id={`${uid}-name`} value={name} maxLength={NAME_MAX} autoFocus onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Description" htmlFor={`${uid}-desc`} optional hint="One or two sentences on what belongs here.">
            <Textarea id={`${uid}-desc`} value={description} maxLength={DESC_MAX} rows={3} onChange={(e) => setDescription(e.target.value)} className="min-h-24 resize-y" />
          </Field>
          <Field label="Position" htmlFor={`${uid}-pos`} optional hint="Lower numbers come first. Leave empty to put it last.">
            <Input id={`${uid}-pos`} type="number" inputMode="numeric" min={0} max={9999} value={position} onChange={(e) => setPosition(e.target.value)} className="w-28 font-mono" />
          </Field>
          {error ? (
            <p role="alert" className="text-[13px] leading-snug text-danger">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" disabled={pending}>
              {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
              {pending ? "Saving" : mode === "create" ? "Create space" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
