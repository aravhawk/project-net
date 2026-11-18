"use client";

import { useState, useTransition } from "react";
import { CheckIcon, EyeIcon, EyeSlashIcon, SpinnerGapIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { resolveFlagsAction, reviewNameAction, reviewUploadAction, setHiddenAction } from "@/app/actions/moderation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const dialogTitle = "type-display pr-10 text-[1.375rem] font-medium tracking-normal normal-case";

function Spinner() {
  return <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden />;
}

/** Uphold, dismiss, and manual hide or restore for one flagged entry or comment. */
export function FlagActions({
  targetType,
  targetId,
  hidden,
  canAct,
}: {
  targetType: "entry" | "comment";
  targetId: string;
  hidden: boolean;
  canAct: boolean;
}) {
  const [pending, start] = useTransition();
  const [which, setWhich] = useState<string | null>(null);

  if (!canAct) {
    return <p className="text-[13px] text-ink-3">Only an administrator can act on this content.</p>;
  }

  function run(key: string, fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) {
    setWhich(key);
    start(async () => {
      const res = await fn();
      if (!res.ok) toast.error(res.error);
      else toast.success(done);
    });
  }
  const busy = (key: string) => pending && which === key;

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={pending}
          onClick={() => run("uphold", () => resolveFlagsAction(targetType, targetId, "upheld"), "Flags upheld")}
        >
          {busy("uphold") ? <Spinner /> : <CheckIcon aria-hidden />} Uphold
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => run("dismiss", () => resolveFlagsAction(targetType, targetId, "dismissed"), "Flags dismissed")}
        >
          {busy("dismiss") ? <Spinner /> : <XIcon aria-hidden />} Dismiss
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() =>
            run(
              "toggle",
              () => setHiddenAction(targetType, targetId, !hidden),
              hidden ? "Restored. The flags stay open." : "Hidden. The flags stay open.",
            )
          }
        >
          {busy("toggle") ? <Spinner /> : hidden ? <EyeIcon aria-hidden /> : <EyeSlashIcon aria-hidden />}
          {hidden ? "Restore" : "Hide"}
        </Button>
      </div>
      <p className="max-w-[56ch] text-[13px] leading-snug text-ink-3">
        Uphold keeps it hidden and tells the author. Dismiss restores it. Hide and Restore change visibility without
        closing the flags.
      </p>
    </div>
  );
}

/**
 * Held image with click to reveal. The thumbnail is blurred until a moderator asks to see it, so nobody is
 * surprised by what they were sent to check.
 */
export function HeldImage({ id, alt, purpose }: { id: string; alt: string; purpose: "avatar" | "cover" | "inline" }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="grid gap-2">
      <button
        type="button"
        data-haptic="selection"
        onClick={() => setRevealed((r) => !r)}
        aria-pressed={revealed}
        aria-label="Show image"
        className={cn(
          "group relative grid place-items-center overflow-hidden rounded-md bg-paper-3 outline-1 -outline-offset-1 outline-ink/10",
          "focus-visible:ring-2 focus-visible:ring-signal focus-visible:ring-offset-2 focus-visible:ring-offset-paper",
          purpose === "avatar" ? "size-36" : "aspect-video w-full sm:w-64",
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/media/${id}?v=thumb`}
          alt={revealed ? alt : ""}
          loading="lazy"
          draggable={false}
          className={cn("size-full object-contain transition-[filter] duration-200", revealed ? "blur-0" : "scale-110 blur-2xl")}
        />
        {!revealed ? (
          <span className="absolute inset-0 grid place-items-center">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-paper px-2.5 py-1.5 text-[13px] font-medium text-ink shadow-paper">
              <EyeIcon className="size-4" aria-hidden /> Click to reveal
            </span>
          </span>
        ) : null}
      </button>
      {revealed ? (
        <a
          href={`/media/${id}`}
          target="_blank"
          rel="noopener noreferrer"
          className="w-fit text-[13px] text-signal underline underline-offset-2"
        >
          Open full size
        </a>
      ) : null}
    </div>
  );
}

export function UploadActions({ uploadId }: { uploadId: string }) {
  const [pending, start] = useTransition();
  const [which, setWhich] = useState<"approved" | "rejected" | null>(null);

  function run(outcome: "approved" | "rejected") {
    setWhich(outcome);
    start(async () => {
      const res = await reviewUploadAction(uploadId, outcome);
      if (!res.ok) toast.error(res.error);
      else toast.success(outcome === "approved" ? "Image approved" : "Image rejected");
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" disabled={pending} onClick={() => run("approved")}>
        {pending && which === "approved" ? <Spinner /> : <CheckIcon aria-hidden />} Approve
      </Button>
      <Button type="button" size="sm" variant="destructive" data-haptic="heavy" disabled={pending} onClick={() => run("rejected")}>
        {pending && which === "rejected" ? <Spinner /> : <XIcon aria-hidden />} Reject
      </Button>
    </div>
  );
}

/** Approve, or reject with a confirmation: rejecting a name suspends the member. */
export function NameActions({ reviewId, name }: { reviewId: string; name: string }) {
  const [pending, start] = useTransition();
  const [which, setWhich] = useState<"approved" | "rejected" | null>(null);
  const [confirm, setConfirm] = useState(false);

  function run(outcome: "approved" | "rejected") {
    setWhich(outcome);
    start(async () => {
      const res = await reviewNameAction(reviewId, outcome);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setConfirm(false);
      toast.success(outcome === "approved" ? "Name approved" : "Name rejected and member suspended");
    });
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={pending} onClick={() => run("approved")}>
          {pending && which === "approved" ? <Spinner /> : <CheckIcon aria-hidden />} Approve
        </Button>
        <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => setConfirm(true)}>
          <XIcon aria-hidden /> Reject
        </Button>
      </div>
      <Dialog open={confirm} onOpenChange={(o) => !pending && setConfirm(o)}>
        <DialogContent className="rounded-md">
          <DialogHeader>
            <DialogTitle className={dialogTitle}>Reject this name?</DialogTitle>
            <DialogDescription>
              {name} is suspended right away and told their name could not be approved. They can appeal to a moderator.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirm(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" data-haptic="heavy" onClick={() => run("rejected")} disabled={pending}>
              {pending ? <Spinner /> : null} Reject and suspend
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
