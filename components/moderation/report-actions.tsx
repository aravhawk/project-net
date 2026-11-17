"use client";

import { useState, useTransition } from "react";
import { BellRingingIcon, CheckIcon, PauseCircleIcon, SpinnerGapIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { resolveAppealAction, resolveMemberReportsAction } from "@/app/actions/moderation";
import { Button } from "@/components/ui/button";
import { ReasonDialog } from "@/components/moderation/reason-dialog";

const spinner = <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden />;

/**
 * Close the reports about one member: dismiss them, or warn or suspend and close them as upheld. When the member is
 * already suspended or banned the reports can be resolved without another action. Ban stays on the member page, where
 * the full consequences are spelled out.
 */
export function MemberReportActions({
  memberId,
  name,
  status,
  canAct,
  canDismiss,
  note,
}: {
  memberId: string;
  name: string;
  status: "pending_verification" | "active" | "suspended" | "banned" | "deleted";
  /** Warn and suspend. False for administrators (nobody acts on them here) and, for moderators, other moderators. */
  canAct: boolean;
  /** Dismiss or resolve. False for your own reports, and for moderators looking at reports about staff. */
  canDismiss: boolean;
  /** Plain explanation shown under the buttons (or instead of them). */
  note: string | null;
}) {
  const [dialog, setDialog] = useState<"warn" | "suspend" | null>(null);
  const [pending, start] = useTransition();
  const [which, setWhich] = useState<string | null>(null);
  const settled = status === "suspended" || status === "banned";
  const deleted = status === "deleted";
  const showResolve = !deleted && (settled || !canAct);

  if (!canDismiss) return <p className="max-w-[44ch] text-[13px] leading-snug text-ink-3">{note}</p>;

  function run(key: string, resolution: Parameters<typeof resolveMemberReportsAction>[1], done: string) {
    setWhich(key);
    start(async () => {
      const res = await resolveMemberReportsAction(memberId, resolution);
      if (!res.ok) toast.error(res.error);
      else toast.success(done);
    });
  }
  const busy = (k: string) => pending && which === k;

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {canAct && !settled && !deleted ? (
          <>
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setDialog("warn")}>
              <BellRingingIcon aria-hidden /> Warn
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setDialog("suspend")}>
              <PauseCircleIcon aria-hidden /> Suspend
            </Button>
          </>
        ) : null}
        {showResolve ? (
          <Button type="button" size="sm" disabled={pending} onClick={() => run("resolve", { kind: "resolve" }, "Reports resolved")}>
            {busy("resolve") ? spinner : <CheckIcon aria-hidden />} Resolve
          </Button>
        ) : null}
        <Button type="button" size="sm" variant={showResolve ? "ghost" : "outline"} disabled={pending} onClick={() => run("dismiss", { kind: "dismiss" }, "Reports dismissed")}>
          {busy("dismiss") ? spinner : <XIcon aria-hidden />} Dismiss
        </Button>
      </div>
      <p className="max-w-[44ch] text-[13px] leading-snug text-ink-3">
        {note ??
          (showResolve
            ? `Resolve closes the reports as upheld without changing ${name}'s account. Dismiss closes them as unfounded.`
            : "Dismiss closes the reports as unfounded. Warn or suspend acts on the member and closes them as upheld. Nothing changes until you choose.")}
      </p>

      {dialog === "warn" ? (
        <ReasonDialog
          title={`Warn ${name}`}
          description={`${name} gets a notification with your message, and the reports are closed as upheld.`}
          label="Message to the member"
          hint="Written plainly. They will read it as you wrote it."
          required
          confirm="Send warning"
          pendingLabel="Sending"
          onClose={() => setDialog(null)}
          onSubmit={async (text) => {
            const res = await resolveMemberReportsAction(memberId, { kind: "warn", reason: text });
            if (res.ok) toast.success("Warning sent and reports closed");
            return res;
          }}
        />
      ) : null}
      {dialog === "suspend" ? (
        <ReasonDialog
          title={`Suspend ${name}`}
          description={`${name} can’t sign in until someone reinstates them, and the reports are closed as upheld. They are told why.`}
          label="Reason shown to the member"
          hint="Also kept in the audit log."
          required
          destructive
          confirm="Suspend"
          pendingLabel="Suspending"
          onClose={() => setDialog(null)}
          onSubmit={async (text) => {
            const res = await resolveMemberReportsAction(memberId, { kind: "suspend", reason: text });
            if (res.ok) toast.success("Member suspended and reports closed");
            return res;
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Decide an appeal. Approve reinstates the member (response optional), reject needs a response the member will read.
 * Appeals from banned members are decided by administrators only.
 */
export function AppealActions({ appealId, name, banned, canDecide }: { appealId: string; name: string; banned: boolean; canDecide: boolean }) {
  const [dialog, setDialog] = useState<"approved" | "rejected" | null>(null);

  if (!canDecide) {
    return <p className="max-w-[40ch] text-[13px] leading-snug text-ink-3">Only an administrator decides appeals from banned members or about moderators.</p>;
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => setDialog("approved")}>
          <CheckIcon aria-hidden /> Approve
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setDialog("rejected")}>
          <XIcon aria-hidden /> Reject
        </Button>
      </div>
      <p className="max-w-[40ch] text-[13px] leading-snug text-ink-3">
        {banned ? "Approving lifts the ban and reinstates the account." : "Approving reinstates the account."} A rejection needs a response, which {name} reads on their account page.
      </p>

      {dialog === "approved" ? (
        <ReasonDialog
          title={`Approve the appeal from ${name}`}
          description={`${name} is reinstated right away and told their appeal was approved.`}
          label="Note to the member"
          hint="They will read it as you wrote it."
          required={false}
          maxLength={1000}
          confirm="Approve and reinstate"
          pendingLabel="Reinstating"
          onClose={() => setDialog(null)}
          onSubmit={async (text) => {
            const res = await resolveAppealAction(appealId, "approved", text);
            if (res.ok) toast.success("Appeal approved and member reinstated");
            return res;
          }}
        />
      ) : null}
      {dialog === "rejected" ? (
        <ReasonDialog
          title={`Reject the appeal from ${name}`}
          description={`${name} stays ${banned ? "banned" : "suspended"} and reads your response on their account page. Be plain and kind.`}
          label="Response to the member"
          hint="Required. Say what was weighed and what happens next."
          required
          maxLength={1000}
          confirm="Reject appeal"
          pendingLabel="Sending"
          destructive
          onClose={() => setDialog(null)}
          onSubmit={async (text) => {
            const res = await resolveAppealAction(appealId, "rejected", text);
            if (res.ok) toast.success("Appeal rejected");
            return res;
          }}
        />
      ) : null}
    </div>
  );
}
