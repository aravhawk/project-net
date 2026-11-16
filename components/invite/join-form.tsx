"use client";

import { useActionState, useId } from "react";
import { ArrowRightIcon, EnvelopeSimpleIcon, GoogleLogoIcon } from "@phosphor-icons/react";
import { startJoinAction } from "@/app/actions/invites";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/forms/submit-button";
import { fieldError, formError } from "@/components/forms/form-message";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";

/**
 * Email step on /join/<code>. Bound invitations show their address read-only. With `google`, the visitor can confirm
 * the address with their Google account instead of an emailed link (it must be the same address).
 */
export function JoinForm({ code, boundEmail, google = false }: { code: string; boundEmail: string | null; google?: boolean }) {
  const [state, action] = useActionState(startJoinAction, null);
  useFormHaptics(state);
  const id = useId();
  const emailError = fieldError(state, "email");
  const generalError = formError(state, ["email"]);

  if (state?.ok && state.message) {
    return (
      <div role="status" className="mt-8 grid gap-2 border-t border-rule pt-6">
        <p className="inline-flex items-center gap-2 text-sm font-medium text-ink">
          <EnvelopeSimpleIcon aria-hidden className="size-4 text-signal" /> Check your email
        </p>
        <p className="text-[15px] leading-relaxed text-ink-2">{state.message}</p>
        <p className="text-[13px] leading-snug text-ink-3">It can take a minute to arrive. Look in spam if you do not see it.</p>
      </div>
    );
  }

  return (
    <form action={action} noValidate className="mt-8 grid gap-5 border-t border-rule pt-6">
      <input type="hidden" name="code" value={code} />
      <Field
        label="Your email address"
        htmlFor={`${id}-email`}
        hint={
          boundEmail
            ? "This invitation was sent to this address, so it is the one you will use."
            : "You will confirm this address when you create your account. It is not shown to other members."
        }
        error={emailError}
      >
        <Input
          id={`${id}-email`}
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          readOnly={Boolean(boundEmail)}
          defaultValue={boundEmail ?? undefined}
          aria-invalid={emailError ? true : undefined}
          aria-describedby={[`${id}-email-hint`, emailError ? `${id}-email-error` : null].filter(Boolean).join(" ")}
          className="h-12 text-base read-only:bg-paper-2 read-only:text-ink-2"
        />
      </Field>
      {generalError ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {generalError}
        </p>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row">
        <SubmitButton pendingLabel="Continuing" className="h-12 w-full sm:w-auto sm:px-6">
          Email me a link
          <ArrowRightIcon aria-hidden />
        </SubmitButton>
        {google ? (
          <SubmitButton name="via" value="google" variant="outline" pendingLabel="Continuing" className="h-12 w-full sm:w-auto sm:px-6">
            <GoogleLogoIcon aria-hidden />
            Continue with Google
          </SubmitButton>
        ) : null}
      </div>
      {google ? (
        <p className="text-[13px] leading-snug text-ink-3">With Google, use the Google account that has the address above.</p>
      ) : null}
    </form>
  );
}
