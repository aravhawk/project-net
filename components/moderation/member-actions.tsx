"use client";

import { useId, useState, useTransition } from "react";
import { ArrowCounterClockwiseIcon, BellRingingIcon, ProhibitIcon, PauseCircleIcon, PlayCircleIcon, SpinnerGapIcon, TrashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { banMemberAction, deleteAccountNowAction, liftBanAction, suspendMemberAction, unsuspendMemberAction, warnMemberAction } from "@/app/actions/moderation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/field";

type Action = "warn" | "suspend" | "unsuspend" | "ban" | "unban";
type Result = { ok: true } | { ok: false; error: string };

const dialogTitle = "type-display pr-10 text-[1.375rem] font-medium tracking-normal normal-case";

/**
 * Warn, suspend, reinstate or ban one member. Reasons are mandatory (except when reinstating) and audited. The
 * server re-checks who may act on whom, so hiding a control here is convenience, never the guard.
 */
export function MemberActions({
  memberId,
  handle,
  name,
  status,
  openInvites,
  inviterName,
  canPenalizeInviter,
  canLiftBan,
  canDelete,
}: {
  memberId: string;
  handle: string;
  name: string;
  status: "pending_verification" | "active" | "suspended" | "banned" | "deleted";
  openInvites: number;
  inviterName: string | null;
  canPenalizeInviter: boolean;
  /** Only administrators can lift a ban. The server enforces it too. */
  canLiftBan: boolean;
  /** Only administrators can delete an account. The server enforces it too. */
  canDelete: boolean;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteControl = canDelete ? (
    <>
      <Button type="button" variant="destructive" size="sm" onClick={() => setDeleting(true)}>
        <TrashIcon aria-hidden /> Delete account
      </Button>
      {deleting ? <DeleteDialog memberId={memberId} name={name} onClose={() => setDeleting(false)} /> : null}
    </>
  ) : null;

  if (status === "deleted") {
    return <p className="max-w-[56ch] text-[15px] leading-relaxed text-ink-2">This account was deleted. Nothing can be changed.</p>;
  }

  if (status === "banned") {
    return (
      <>
        <p className="max-w-[56ch] text-[15px] leading-relaxed text-ink-2">
          {name} is banned and can’t sign in. Their open invites were revoked and stay revoked.
          {canLiftBan ? " Only an administrator can lift a ban, and the reason is kept in the audit log." : " Only an administrator can lift a ban."}
        </p>
        {canLiftBan || canDelete ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {canLiftBan ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setAction("unban")}>
                <ArrowCounterClockwiseIcon aria-hidden /> Lift ban
              </Button>
            ) : null}
            {deleteControl}
          </div>
        ) : null}
        <ActionDialog
          key={action ?? "closed"}
          action={action}
          onClose={() => setAction(null)}
          memberId={memberId}
          handle={handle}
          name={name}
          openInvites={openInvites}
          inviterName={inviterName}
          canPenalizeInviter={false}
        />
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setAction("warn")}>
          <BellRingingIcon aria-hidden /> Warn
        </Button>
        {status === "suspended" ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setAction("unsuspend")}>
            <PlayCircleIcon aria-hidden /> Reinstate
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={() => setAction("suspend")}>
            <PauseCircleIcon aria-hidden /> Suspend
          </Button>
        )}
        <Button type="button" variant="destructive" size="sm" onClick={() => setAction("ban")}>
          <ProhibitIcon aria-hidden /> Ban
        </Button>
        {deleteControl}
      </div>

      <ActionDialog
        key={action ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        memberId={memberId}
        handle={handle}
        name={name}
        openInvites={openInvites}
        inviterName={inviterName}
        canPenalizeInviter={canPenalizeInviter}
      />
    </>
  );
}

const COPY: Record<Action, { title: (n: string) => string; body: (n: string) => string; confirm: string; pending: string; done: string; reasonLabel: string; hint: string; required: boolean }> = {
  warn: {
    title: (n) => `Warn ${n}`,
    body: (n) => `${n} gets a notification with your message. Nothing else changes.`,
    confirm: "Send warning",
    pending: "Sending",
    done: "Warning sent",
    reasonLabel: "Message to the member",
    hint: "Written plainly. They will read it as you wrote it.",
    required: true,
  },
  suspend: {
    title: (n) => `Suspend ${n}`,
    body: (n) => `${n} can’t sign in to the network until someone reinstates them. They are told why.`,
    confirm: "Suspend",
    pending: "Suspending",
    done: "Member suspended",
    reasonLabel: "Reason shown to the member",
    hint: "Also kept in the audit log.",
    required: true,
  },
  unsuspend: {
    title: (n) => `Reinstate ${n}`,
    body: (n) => `${n} regains access and is told their account was reinstated.`,
    confirm: "Reinstate",
    pending: "Reinstating",
    done: "Member reinstated",
    reasonLabel: "Note for the audit log",
    hint: "",
    required: false,
  },
  unban: {
    title: (n) => `Lift the ban on ${n}`,
    body: (n) => `${n} can sign in again and is told their account was reinstated. Invites revoked by the ban stay revoked, and a slot taken from their inviter is not given back.`,
    confirm: "Lift ban",
    pending: "Lifting",
    done: "Ban lifted",
    reasonLabel: "Reason for the audit log",
    hint: "Required. Not shown to the member.",
    required: true,
  },
  ban: {
    title: (n) => `Ban ${n}`,
    body: (n) => `${n} is removed from the network and can’t sign in. Only an administrator can lift a ban later.`,
    confirm: "Ban member",
    pending: "Banning",
    done: "Member banned",
    reasonLabel: "Reason for the audit log",
    hint: "Not shown to the member.",
    required: true,
  },
};

function ActionDialog({
  action,
  onClose,
  memberId,
  handle,
  name,
  openInvites,
  inviterName,
  canPenalizeInviter,
}: {
  action: Action | null;
  onClose: () => void;
  memberId: string;
  handle: string;
  name: string;
  openInvites: number;
  inviterName: string | null;
  canPenalizeInviter: boolean;
}) {
  const uid = useId();
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [penalize, setPenalize] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!action) return null;
  const copy = COPY[action];
  const confirmed = action !== "ban" || typed.trim().replace(/^@/, "").toLowerCase() === handle;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending || !action) return;
    if (copy.required && reason.trim().length < 3) {
      setError("Add a short reason.");
      return;
    }
    if (!confirmed) {
      setError(`Type @${handle} to confirm.`);
      return;
    }
    setError(null);
    start(async () => {
      let res: Result;
      if (action === "warn") res = await warnMemberAction(memberId, reason);
      else if (action === "suspend") res = await suspendMemberAction(memberId, reason);
      else if (action === "unsuspend") res = await unsuspendMemberAction(memberId, reason);
      else if (action === "unban") res = await liftBanAction(memberId, reason);
      else res = await banMemberAction(memberId, reason, penalize && canPenalizeInviter);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.success(copy.done);
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !pending && !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md sm:max-w-lg">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle className={dialogTitle}>{copy.title(name)}</DialogTitle>
            <DialogDescription>{copy.body(name)}</DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <label htmlFor={`${uid}-reason`} className="flex items-baseline justify-between text-sm font-medium text-ink">
              <span>{copy.reasonLabel}</span>
              {!copy.required ? <span className="text-xs font-normal text-ink-3">Optional</span> : null}
            </label>
            <Textarea
              id={`${uid}-reason`}
              value={reason}
              maxLength={500}
              rows={3}
              autoFocus
              onChange={(e) => {
                setReason(e.target.value);
                setError(null);
              }}
              aria-invalid={error ? true : undefined}
              className="min-h-24 resize-y"
            />
            {copy.hint ? <p className="text-[13px] leading-snug text-ink-3">{copy.hint}</p> : null}
          </div>

          {action === "ban" ? (
            <>
              <ul className="grid gap-1.5 border-y border-rule py-3 text-[14px] leading-snug text-ink-2">
                <li>
                  {openInvites > 0 ? `${openInvites} open ${openInvites === 1 ? "invite is" : "invites are"} revoked.` : "They have no open invites to revoke."}
                </li>
                <li>
                  {inviterName
                    ? `${inviterName}, who invited them, is told that someone they invited was removed. The message names no one and gives no reason.`
                    : "They were not invited by anyone, so nobody is told."}
                </li>
              </ul>
              {canPenalizeInviter && inviterName ? (
                <label className="flex cursor-pointer items-start gap-3 text-[15px] leading-snug text-ink">
                  <input type="checkbox" data-haptic="selection" checked={penalize} onChange={(e) => setPenalize(e.target.checked)} className="mt-1 size-4 shrink-0 accent-signal" />
                  <span>
                    This was spam or abuse. Take one invite slot from {inviterName}.
                    <span className="mt-0.5 block text-[13px] text-ink-3">The slot is gone for good and the change is recorded.</span>
                  </span>
                </label>
              ) : null}
              <div className="grid gap-1.5">
                <label htmlFor={`${uid}-confirm`} className="text-sm font-medium text-ink">
                  Type <span className="font-mono">@{handle}</span> to confirm
                </label>
                <Input id={`${uid}-confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} className="font-mono" />
              </div>
            </>
          ) : null}

          {error ? (
            <p role="alert" className="text-[13px] leading-snug text-danger">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" variant={action === "ban" || action === "suspend" ? "destructive" : "default"} data-haptic={action === "ban" || action === "suspend" ? "heavy" : undefined} disabled={pending || !confirmed}>
              {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
              {pending ? copy.pending : copy.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * An administrator erases an account at once. One confirming press, no reason to type: the dialog says exactly what goes, and
 * the server re-checks that the actor is an administrator and the target is neither an administrator nor themselves.
 */
function DeleteDialog({ memberId, name, onClose }: { memberId: string; name: string; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function confirm() {
    if (pending) return;
    setError(null);
    start(async () => {
      const res = await deleteAccountNowAction(memberId);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const released = res.data.released;
      toast.success(released.length > 0 ? `Account deleted. ${released.join(", ")} can now be linked elsewhere.` : "Account deleted");
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !pending && !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className={dialogTitle}>Delete {name}’s account</DialogTitle>
          <DialogDescription>This happens now and can’t be undone.</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-1.5 border-y border-rule py-3 text-[14px] leading-snug text-ink-2">
          <li>Their projects, entries, comments, images and saved things are erased.</li>
          <li>Their sign-in is removed. GitHub, ORCID and domains they connected are released, so they can be linked to another account.</li>
          <li>Open invitations are deleted. If they invited anyone, their place in the invite lineage stays as “Former member” and whoever invited them keeps that slot spent. If not, nothing of them stays and their inviter gets the slot back.</li>
        </ul>
        {error ? (
          <p role="alert" className="text-[13px] leading-snug text-danger">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" data-haptic="heavy" onClick={confirm} disabled={pending}>
            {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : <TrashIcon aria-hidden />}
            {pending ? "Deleting" : "Delete account"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
