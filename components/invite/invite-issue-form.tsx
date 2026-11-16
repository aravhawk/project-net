"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { PlusIcon } from "@phosphor-icons/react";
import { issueInviteAction } from "@/app/actions/invites";
import { CopyButton } from "@/components/forms/copy-button";
import { fieldError, formError } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field, Input } from "@/components/ui/field";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";

/**
 * Issue an invitation. Leave the email blank for a shareable link, or enter one to bind the invitation to that
 * person and email it. TTLs come from the server so the client never imports server configuration.
 */
export function InviteIssueForm({
  available,
  linkPrefix,
  ttlDays,
}: {
  available: number;
  /** Everything before the code in a shareable link (lib/invites/link.ts), computed on the server. */
  linkPrefix: string;
  ttlDays: { bound: number; open: number };
}) {
  const [state, action] = useActionState(issueInviteAction, null);
  useFormHaptics(state);
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const emailError = fieldError(state, "email");
  const general = formError(state, ["email"]);
  const disabled = available <= 0;

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={action} noValidate className="grid gap-5">
      <fieldset disabled={disabled} className="grid gap-5 disabled:opacity-60">
        <legend className="sr-only">Invite someone</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Email address"
            htmlFor={`${id}-email`}
            optional
            hint={`Locks the invitation to that person, for ${ttlDays.bound} days. Blank gives a ${ttlDays.open} day link.`}
            error={emailError}
          >
            <Input
              id={`${id}-email`}
              name="email"
              type="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={emailError ? true : undefined}
              aria-describedby={`${id}-email-hint${emailError ? ` ${id}-email-error` : ""}`}
              className="h-11"
            />
          </Field>
          <Field label="Note to yourself" htmlFor={`${id}-note`} optional hint="Only you see this.">
            <Input id={`${id}-note`} name="note" maxLength={200} autoComplete="off" aria-describedby={`${id}-note-hint`} className="h-11" />
          </Field>
        </div>
      </fieldset>

      {general ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {general}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <SubmitButton pendingLabel="Creating" disabled={disabled} className="h-11 w-full sm:w-auto sm:px-5">
          <PlusIcon aria-hidden /> Create invitation
        </SubmitButton>
        {disabled ? <p className="text-[13px] text-ink-3">You have no invitations left to issue.</p> : null}
      </div>

      {state?.ok && state.data ? (
        <div role="status" className="grid gap-3 border-t border-rule pt-4">
          <p className="text-[14px] leading-snug text-ink-2">{state.message}</p>
          <p className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-[15px] tracking-[0.06em] text-ink">{state.data.code}</span>
            <CopyButton value={`${linkPrefix}${state.data.code}`} label="Copy link" copiedMessage="Link copied" size="xs" className="h-10 px-3 sm:h-7 sm:px-2.5" />
          </p>
        </div>
      ) : null}
    </form>
  );
}
