"use client";

import { useId, useState, useTransition } from "react";
import { createRoot } from "react-dom/client";
import { FlagIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { flagAction } from "@/app/actions/moderation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/field";
import { FLAG_REASON_OPTIONS, type FlagReasonValue } from "@/lib/moderation/labels";
import { cn } from "@/lib/utils";

type Target = { targetType: "entry" | "comment"; targetId: string };

const DETAIL_MAX = 500; // mirrors FLAG_DETAIL_MAX in lib/moderation/flags.ts (server-only module)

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
        className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-[13px] text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink"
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
      setError("Choose the reason that fits best.");
      return;
    }
    setError(null);
    start(async () => {
      const res = await flagAction({ targetType, targetId, reason, detail: detail.trim() || undefined });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      onOpenChange(false);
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

          <fieldset className="grid gap-0.5" aria-describedby={error ? `${uid}-error` : undefined}>
            <legend className="mb-1.5 text-sm font-medium text-ink">What is wrong with it?</legend>
            {FLAG_REASON_OPTIONS.map((o) => {
              const id = `${uid}-${o.value}`;
              const checked = reason === o.value;
              return (
                <label
                  key={o.value}
                  htmlFor={id}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors",
                    checked ? "border-signal bg-signal-wash" : "border-transparent hover:bg-paper-2",
                    "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-signal/40",
                  )}
                >
                  <input
                    id={id}
                    type="radio"
                    name={`${uid}-reason`}
                    value={o.value}
                    checked={checked}
                    onChange={() => {
                      setReason(o.value);
                      setError(null);
                    }}
                    className="mt-1 size-4 shrink-0 accent-signal"
                  />
                  <span className="grid gap-0.5">
                    <span className="text-[15px] font-medium leading-snug text-ink">{o.label}</span>
                    <span className="text-[13px] leading-snug text-ink-2">{o.description}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          <div className="grid gap-1.5">
            <label htmlFor={`${uid}-detail`} className="flex items-baseline justify-between text-sm font-medium text-ink">
              <span>Anything a moderator should know</span>
              <span className="text-xs font-normal text-ink-3">Optional</span>
            </label>
            <Textarea
              id={`${uid}-detail`}
              value={detail}
              maxLength={DETAIL_MAX}
              rows={3}
              onChange={(e) => setDetail(e.target.value)}
              className="min-h-20 resize-y"
            />
            <p className="text-right font-mono text-xs text-ink-3 tabular-nums">
              {detail.length} / {DETAIL_MAX}
            </p>
          </div>

          {error ? (
            <p id={`${uid}-error`} role="alert" className="text-[13px] leading-snug text-danger">
              {error}
            </p>
          ) : null}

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
