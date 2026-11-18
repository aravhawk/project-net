"use client";

import { useState, useTransition } from "react";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Avatar } from "@/components/member/avatar";
import { MemberName, type MemberRef } from "@/components/member/member-name";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { addCollaboratorAction, removeCollaboratorAction } from "@/app/(app)/e/actions";

/** Owner-only: add collaborators by handle and remove them. Collaborators can post updates. */
export function CollaboratorsManager({ projectId, collaborators }: { projectId: string; collaborators: MemberRef[] }) {
  const [handle, setHandle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <div className="grid gap-3">
      {collaborators.length > 0 ? (
        <ul className="grid gap-2">
          {collaborators.map((m) => (
            <li key={m.id} className="flex items-center gap-2 text-[13px]">
              <Avatar name={m.legalName} src={m.avatarUrl} size={24} />
              <MemberName member={m} showHandle={false} className="min-w-0" />
              <button
                type="button"
                aria-label={`Remove ${m.legalName} as a collaborator`}
                data-haptic="selection"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const res = await removeCollaboratorAction(projectId, m.id);
                    if (!res.ok) toast.error(res.error);
                  })
                }
                className="ml-auto grid size-8 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink disabled:opacity-50"
              >
                <XIcon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] leading-relaxed text-ink-3">No collaborators yet. Collaborators can post updates to this project.</p>
      )}
      <form
        className="grid gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!handle.trim()) return;
          setError(null);
          start(async () => {
            const res = await addCollaboratorAction(projectId, handle);
            if (!res.ok) {
              setError(res.error);
              return;
            }
            setHandle("");
            toast.success("Collaborator added");
          });
        }}
      >
        <label htmlFor="collab-handle" className="sr-only">
          Member handle
        </label>
        <div className="flex gap-2">
          <Input
            id="collab-handle"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            placeholder="@handle"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "collab-error" : undefined}
            className="min-w-0 flex-1"
          />
          <Button type="submit" variant="outline" disabled={pending || !handle.trim()}>
            <PlusIcon /> Add
          </Button>
        </div>
        {error ? (
          <p id="collab-error" role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}
