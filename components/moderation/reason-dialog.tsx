"use client";

import { useId, useState, useTransition } from "react";
import { SpinnerGapIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/field";

type Result = { ok: true } | { ok: false; error: string };

const dialogTitle = "type-display pr-10 text-[1.375rem] font-medium tracking-normal normal-case";

/**
 * One text box, one decision. Used where staff write something a member will read (an appeal response, a warning)
 * or something the audit log keeps. Mount it only while open so its state resets each time.
 */
export function ReasonDialog({
  title,
  description,
  label,
  hint,
  required,
  confirm,
  pendingLabel,
  destructive,
  maxLength = 500,
  minLength = 3,
  onSubmit,
  onClose,
}: {
  title: string;
  description: React.ReactNode;
  label: string;
  hint?: string;
  required: boolean;
  confirm: string;
  pendingLabel: string;
  destructive?: boolean;
  maxLength?: number;
  minLength?: number;
  onSubmit: (text: string) => Promise<Result>;
  onClose: () => void;
}) {
  const uid = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (required && text.trim().length < minLength) {
      setError("Add a short note.");
      return;
    }
    setError(null);
    start(async () => {
      const res = await onSubmit(text.trim());
      if (!res.ok) setError(res.error);
      else onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !pending && !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md sm:max-w-lg">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle className={dialogTitle}>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <label htmlFor={`${uid}-text`} className="flex items-baseline justify-between text-sm font-medium text-ink">
              <span>{label}</span>
              {!required ? <span className="text-xs font-normal text-ink-3">Optional</span> : null}
            </label>
            <Textarea
              id={`${uid}-text`}
              value={text}
              maxLength={maxLength}
              rows={4}
              autoFocus
              onChange={(e) => {
                setText(e.target.value);
                setError(null);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={hint ? `${uid}-hint` : undefined}
              className="min-h-28 resize-y"
            />
            <div className="flex items-baseline justify-between gap-4">
              {hint ? (
                <p id={`${uid}-hint`} className="text-[13px] leading-snug text-ink-3">
                  {hint}
                </p>
              ) : (
                <span />
              )}
              <p className="shrink-0 font-mono text-xs text-ink-3 tabular-nums">
                {text.length} / {maxLength}
              </p>
            </div>
          </div>
          {error ? (
            <p role="alert" className="text-[13px] leading-snug text-danger">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" variant={destructive ? "destructive" : "default"} data-haptic={destructive ? "heavy" : undefined} disabled={pending}>
              {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
              {pending ? pendingLabel : confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
