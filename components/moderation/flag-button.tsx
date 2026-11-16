"use client";

import { useId, useState, useTransition } from "react";
import { createRoot } from "react-dom/client";
import { FlagIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { flagAction } from "@/app/actions/moderation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FLAG_REASON_OPTIONS, type FlagReasonValue } from "@/lib/moderation/labels";
import { ReasonFields } from "@/components/moderation/reason-fields";
import { haptic } from "@/lib/haptics";

type Target = { targetType: "entry" | "comment"; targetId: string };

/**
 * Flag an entry or comment. `menu-item` renders a DropdownMenuItem that opens the dialog; `button` renders a small
 * ghost button. Flags are private: the author is never told who flagged, and the server decides when to auto-hide.
 */
export function FlagButton({ targetType, targetId, variant = "button" }: Target & { variant?: "menu-item" | "button" }) {
  const [open, setOpen] = useState(false);

  if (variant === "menu-item") {
    return (
      <DropdownMenuItem
        className="rounded-md"
        onSelect={() => {
          // The menu unmounts this component as it closes, so the dialog is hosted in its own root.
          openFlagDialog({ targetType, targetId });
        }}
      >
        <FlagIcon /> Flag
      </DropdownMenuItem>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-10 items-center gap-1 rounded-md px-2.5 text-[13px] text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink sm:h-8 sm:px-2"
      >
        <FlagIcon className="size-3.5" aria-hidden /> Flag
      </button>
      <FlagDialog open={open} onOpenChange={setOpen} targetType={targetType} targetId={targetId} />
    </>
  );
}

/** Mount a flag dialog outside React's current tree. Used by the menu item, which unmounts when the menu closes. */
function openFlagDialog(target: Target) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const dispose = () =>
    window.setTimeout(() => {
      root.unmount();
      host.remove();
    }, 250); // let the exit animation finish
  root.render(<HostedFlagDialog {...target} onClosed={dispose} />);
}

function HostedFlagDialog({ onClosed, ...target }: Target & { onClosed: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <FlagDialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) onClosed();
      }}
      {...target}
    />
  );
}

function FlagDialog({ open, onOpenChange, targetType, targetId }: Target & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const uid = useId();
  const [reason, setReason] = useState<FlagReasonValue | null>(null);
  const [detail, setDetail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const noun = targetType === "entry" ? "entry" : "comment";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!reason) {
      haptic("error");
      setError("Choose the reason that fits best.");
      return;
    }
    setError(null);
    start(async () => {
      const res = await flagAction({ targetType, targetId, reason, detail: detail.trim() || undefined });
      if (!res.ok) {
        haptic("error");
        setError(res.error);
        return;
      }
      onOpenChange(false);
      haptic("success");
      toast.success("Thanks. Moderators will review it.");
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md sm:max-w-lg">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle className="type-display pr-10 text-[1.375rem] font-medium tracking-normal normal-case">
              Flag this {noun}
            </DialogTitle>
            <DialogDescription>
              Flags are private. The author is not told who flagged. When enough members flag the same thing, it is hidden
              until a moderator reviews it.
            </DialogDescription>
          </DialogHeader>

          <ReasonFields
            uid={uid}
            options={FLAG_REASON_OPTIONS}
            reason={reason}
            onReason={(v) => {
              setReason(v);
              setError(null);
            }}
            detail={detail}
            onDetail={setDetail}
            legend="What is wrong with it?"
            error={error}
          />

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" disabled={pending}>
              {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
              {pending ? "Sending" : "Send flag"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
