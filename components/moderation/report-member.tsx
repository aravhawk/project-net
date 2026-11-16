"use client";

import { useId, useState, useTransition } from "react";
import { SpinnerGapIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { reportMemberAction } from "@/app/actions/moderation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { USER_REPORT_REASON_OPTIONS, type FlagReasonValue } from "@/lib/moderation/labels";
import { ReasonFields } from "@/components/moderation/reason-fields";
import { haptic } from "@/lib/haptics";

/**
 * Report a member. Reports are private and never change anything by themselves: moderators read them, group them per
 * member, and decide. The member is not told who reported.
 */
export function ReportMemberDialog({
  open,
  onOpenChange,
  targetId,
  name,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetId: string;
  name: string;
}) {
  const uid = useId();
  const [reason, setReason] = useState<FlagReasonValue | null>(null);
  const [detail, setDetail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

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
      const res = await reportMemberAction({ targetId, reason, detail: detail.trim() || undefined });
      if (!res.ok) {
        haptic("error");
        setError(res.error);
        return;
      }
      onOpenChange(false);
      setReason(null);
      setDetail("");
      haptic("success");
      toast.success("Thanks. Moderators will review your report.");
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md sm:max-w-lg">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle className="type-display pr-10 text-[1.375rem] font-medium tracking-normal normal-case">Report {name}</DialogTitle>
            <DialogDescription>
              Reports are private. {name} is not told who reported. Nothing happens automatically: a moderator reads every report and decides.
            </DialogDescription>
          </DialogHeader>
          <ReasonFields
            uid={uid}
            options={USER_REPORT_REASON_OPTIONS}
            reason={reason}
            onReason={(v) => {
              setReason(v);
              setError(null);
            }}
            detail={detail}
            onDetail={setDetail}
            legend="What is the concern?"
            error={error}
          />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" disabled={pending}>
              {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
              {pending ? "Sending" : "Send report"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
