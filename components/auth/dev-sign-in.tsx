"use client";

import { useActionState, useId } from "react";
import { ArrowRightIcon } from "@phosphor-icons/react";
import { devSignInAction } from "@/app/actions/auth";
import { fieldError, formError } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field, Input } from "@/components/ui/field";
import { memberNo } from "@/lib/format";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";

export type DevMember = { email: string; legalName: string; handle: string; memberNo: number; status: string };

/**
 * Development sign-in (local cookie identity). The server page renders this only when development auth is on, which
 * is never the case with Clerk configured or on a Netlify deploy.
 */
export function DevSignIn({ members }: { members: DevMember[] }) {
  const [state, action] = useActionState(devSignInAction, null);
  useFormHaptics(state);
  const id = useId();
  const emailError = fieldError(state, "email");
  const general = formError(state, ["email"]);

  return (
    <form action={action} noValidate className="grid gap-8">
      <div className="grid gap-5">
        <p className="type-meta">Development sign-in</p>
        <Field
          label="Email address"
          htmlFor={`${id}-email`}
          hint="Any address works. Use an invited address to continue setting up, or a member’s address to sign in as them."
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
            aria-invalid={emailError ? true : undefined}
            aria-describedby={`${id}-email-hint${emailError ? ` ${id}-email-error` : ""}`}
            className="h-12 text-base"
          />
        </Field>
        {general ? (
          <p role="alert" className="text-[13px] text-danger">
            {general}
          </p>
        ) : null}
        <SubmitButton pendingLabel="Signing in" className="h-12 w-full sm:w-auto sm:self-start sm:px-6">
          Continue
          <ArrowRightIcon aria-hidden />
        </SubmitButton>
      </div>

      {members.length > 0 ? (
        <section aria-labelledby={`${id}-members`} className="grid gap-3 border-t border-rule pt-6">
          <h2 id={`${id}-members`} className="text-sm font-medium text-ink">
            Or continue as an existing member
          </h2>
          <ul className="m-0 max-h-[22rem] list-none divide-y divide-rule overflow-y-auto border-y border-rule p-0">
            {members.map((m) => (
              <li key={m.email}>
                <button
                  type="submit"
                  name="memberEmail"
                  value={m.email}
                  className="flex w-full items-center justify-between gap-4 px-1 py-3 text-left transition-colors hover:bg-paper-2/60 sm:px-3"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] font-medium text-ink">{m.legalName}</span>
                    <span className="type-meta block truncate">
                      @{m.handle} · {memberNo(m.memberNo)}
                      {m.status === "pending_verification" ? " · Setting up" : ""}
                    </span>
                  </span>
                  <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-ink-3" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </form>
  );
}
