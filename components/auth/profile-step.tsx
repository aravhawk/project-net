"use client";

import { useActionState, useId, useState } from "react";
import { ArrowRightIcon } from "@phosphor-icons/react";
import { registerAction } from "@/app/actions/onboarding";
import { HandleField } from "@/components/auth/handle-field";
import { fieldError, formError } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";

const BIO_MAX = 280;
/** Mirrors MIN_AGE in lib/identity/register.ts (that module is server only). */
const MIN_AGE = 13;

function LegalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener" className="text-signal underline underline-offset-4">
      {children}
    </a>
  );
}

function Agreement({
  id,
  name,
  checked,
  onChange,
  error,
  children,
}: {
  id: string;
  name: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="flex cursor-pointer items-start gap-3 text-[15px] leading-snug text-ink">
        <input
          id={id}
          name={name}
          type="checkbox"
          required
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          data-haptic="selection"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="mt-0.5 size-5 shrink-0 cursor-pointer accent-signal"
        />
        <span>{children}</span>
      </label>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[13px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}


/** Onboarding step 1: official name, handle, optional bio, age, terms and code of conduct. */
export function ProfileStep() {
  const [state, action] = useActionState(registerAction, null);
  useFormHaptics(state);
  const id = useId();
  const [bio, setBio] = useState("");
  // React clears uncontrolled fields after a form action finishes, even a failed one, so the typed name stays in state.
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState({ age: false, terms: false, coc: false });
  const nameError = fieldError(state, "legalName");
  const bioError = fieldError(state, "bio");
  const cocError = fieldError(state, "coc");
  const general = formError(state, ["legalName", "handle", "bio", "coc", "terms", "age"]);

  return (
    <form action={action} noValidate className="grid gap-7">
      <Field
        label="Full name"
        htmlFor={`${id}-name`}
        hint="Your real name, as it appears on your work. Shown on everything you post."
        error={nameError}
      >
        <Input
          id={`${id}-name`}
          name="legalName"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          required
          maxLength={100}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={`${id}-name-hint${nameError ? ` ${id}-name-error` : ""}`}
          className="h-12 text-base"
        />
      </Field>

      <HandleField id={`${id}-handle`} error={fieldError(state, "handle")} />

      <Field
        label="Short bio"
        htmlFor={`${id}-bio`}
        optional
        hint={
          <span className="flex items-baseline justify-between gap-4">
            <span>What you work on.</span>
            <span className="font-mono text-xs tabular-nums">
              {bio.length} / {BIO_MAX}
            </span>
          </span>
        }
        error={bioError}
      >
        <Textarea
          id={`${id}-bio`}
          name="bio"
          rows={3}
          maxLength={BIO_MAX}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          aria-invalid={bioError ? true : undefined}
          aria-describedby={`${id}-bio-hint${bioError ? ` ${id}-bio-error` : ""}`}
          className="min-h-24"
        />
      </Field>

      <fieldset className="grid gap-4 border-t border-rule pt-6">
        <legend className="sr-only">Age, terms and code of conduct</legend>
        <Agreement id={`${id}-age`} name="age" checked={agreed.age} onChange={(v) => setAgreed((a) => ({ ...a, age: v }))} error={fieldError(state, "age")}>
          I am at least {MIN_AGE} years old.
        </Agreement>
        <Agreement id={`${id}-terms`} name="terms" checked={agreed.terms} onChange={(v) => setAgreed((a) => ({ ...a, terms: v }))} error={fieldError(state, "terms")}>
          I agree to the <LegalLink href="/terms">terms of service</LegalLink> and the{" "}
          <LegalLink href="/privacy">privacy policy</LegalLink>.
        </Agreement>
        <Agreement id={`${id}-coc`} name="coc" checked={agreed.coc} onChange={(v) => setAgreed((a) => ({ ...a, coc: v }))} error={cocError}>
          I agree to the <LegalLink href="/conduct">code of conduct</LegalLink>.
        </Agreement>
      </fieldset>

      <label className="flex cursor-pointer items-start gap-3 text-[15px] leading-snug text-ink">
        <input name="digest" type="checkbox" data-haptic="selection" className="mt-0.5 size-5 shrink-0 cursor-pointer accent-signal" />
        <span>Send me a daily email digest of unread notifications. I can change this in settings.</span>
      </label>

      {general ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {general}
        </p>
      ) : null}

      <SubmitButton pendingLabel="Saving" className="h-12 w-full sm:w-auto sm:self-start sm:px-6">
        Continue
        <ArrowRightIcon aria-hidden />
      </SubmitButton>
    </form>
  );
}
