"use client";

import { useId, useRef, useState, useTransition } from "react";
import { VerifiedMark } from "@/components/member/verified-mark";
import { MagnifyingGlassIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { grantSlotsAction, lookupMemberAction } from "@/app/actions/admin";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { STATUS_LABEL } from "@/lib/moderation/labels";

type Found = { id: string; handle: string; legalName: string; verified: boolean; status: string; unlimited: boolean; available: number; cap: number };

/**
 * Two steps on one form: find the member by handle (so the administrator sees who they are about to change and how many
 * slots they have), then give or take slots with a reason. The reason is required and audited.
 */
export function SlotGrantForm() {
  const uid = useId();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [handle, setHandle] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [delta, setDelta] = useState("1");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [looking, startLookup] = useTransition();
  const [saving, startSave] = useTransition();

  function lookup(e: React.FormEvent) {
    e.preventDefault();
    if (looking || !handle.trim()) return;
    setLookupError(null);
    setFound(null);
    startLookup(async () => {
      const res = await lookupMemberAction(handle);
      if (!res.ok) setLookupError(res.error);
      else if (!res.data) setLookupError("No member has that handle.");
      else {
        setFound(res.data);
        requestAnimationFrame(() => reasonRef.current?.focus());
      }
    });
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!found || saving) return;
    const n = Number(delta);
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 10) {
      setError("Enter a whole number from 1 to 10, positive to give or negative to take.");
      return;
    }
    if (reason.trim().length < 3) {
      setError("Add a short reason. It is kept in the audit log.");
      return;
    }
    setError(null);
    startSave(async () => {
      const res = await grantSlotsAction(found.id, n, reason);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.success(`${n > 0 ? "Gave" : "Took"} ${Math.abs(n)} ${Math.abs(n) === 1 ? "slot" : "slots"} ${n > 0 ? "to" : "from"} ${found.legalName}`);
      setFound(null);
      setHandle("");
      setReason("");
      setDelta("1");
    });
  }

  return (
    <div className="grid max-w-xl gap-6 px-4 sm:px-6">
      <form onSubmit={lookup} noValidate className="flex items-end gap-3" role="search">
        <Field label="Member handle" htmlFor={`${uid}-handle`} error={lookupError} className="min-w-0 flex-1">
          <Input
            id={`${uid}-handle`}
            value={handle}
            onChange={(e) => {
              setHandle(e.target.value);
              setFound(null);
              setLookupError(null);
            }}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={lookupError ? true : undefined}
            className="font-mono"
          />
        </Field>
        <Button type="submit" variant="outline" disabled={looking || !handle.trim()} className="mb-px">
          {looking ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : <MagnifyingGlassIcon aria-hidden />}
          Find
        </Button>
      </form>

      {found ? (
        <form onSubmit={save} noValidate className="grid gap-5 border-t border-rule pt-5">
          <div className="grid gap-0.5">
            <p className="flex items-center gap-1.5 text-[17px] font-medium text-ink">
              {found.legalName}
              {found.verified ? <VerifiedMark className="size-4" /> : null}
            </p>
            <p className="text-[14px] text-ink-3">
              @{found.handle}, {STATUS_LABEL[found.status]?.toLowerCase() ?? found.status}.{" "}
              {found.unlimited ? "Administrator, unlimited invitations." : `${found.available} of ${found.cap} slots free.`}
            </p>
          </div>
          <Field label="Change" htmlFor={`${uid}-delta`} hint="Positive gives slots, negative takes them. Up to 10 at a time.">
            <Input
              id={`${uid}-delta`}
              type="number"
              inputMode="numeric"
              min={-10}
              max={10}
              step={1}
              value={delta}
              onChange={(e) => setDelta(e.target.value)}
              className="w-28 font-mono"
            />
          </Field>
          <Field label="Reason" htmlFor={`${uid}-reason`} hint="Kept in the audit log." error={error}>
            <Textarea
              id={`${uid}-reason`}
              ref={reasonRef}
              value={reason}
              maxLength={300}
              rows={2}
              onChange={(e) => {
                setReason(e.target.value);
                setError(null);
              }}
              aria-invalid={error ? true : undefined}
              className="min-h-20 resize-y"
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={saving}>
              {saving ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
              {saving ? "Saving" : "Save change"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setFound(null)} disabled={saving}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
