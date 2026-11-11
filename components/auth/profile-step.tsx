"use client";

import { useActionState, useId, useState } from "react";
import { ArrowRightIcon } from "@phosphor-icons/react";
import { registerAction } from "@/app/actions/onboarding";
import { HandleField } from "@/components/auth/handle-field";
import { fieldError, formError } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field, Input, Textarea } from "@/components/ui/field";

const BIO_MAX = 280;

const CONDUCT_SUMMARY = [
  "Use your real name and never impersonate anyone.",
  "Credit other people’s work and link what you build on.",
  "Critique the work, not the person.",
  "No harassment, spam or unsafe content.",
];

/** Onboarding step 1: official name, handle, optional bio, code of conduct. */
export function ProfileStep() {
  const [state, action] = useActionState(registerAction, null);
  const id = useId();
  const [bio, setBio] = useState("");
  const nameError = fieldError(state, "legalName");
  const bioError = fieldError(state, "bio");
  const cocError = fieldError(state, "coc");
  const general = formError(state, ["legalName", "handle", "bio", "coc"]);

  return (
    <form action={action} noValidate className="grid gap-7">
      <Field
        label="Official full name"
        htmlFor={`${id}-name`}
        hint="Shown publicly next to your handle, and checked against the GitHub, ORCID or domain you verify next. Use the name on your ID or publications."
        error={nameError}
      >
        <Input
          id={`${id}-name`}
          name="legalName"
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
            <span>What you work on, in a sentence or two.</span>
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
        <legend className="text-sm font-medium text-ink">Code of conduct</legend>
        <ul className="grid gap-1.5 text-[15px] leading-relaxed text-ink-2">
          {CONDUCT_SUMMARY.map((line) => (
            <li key={line} className="flex gap-3">
              <span aria-hidden className="mt-[0.7em] h-px w-3 shrink-0 bg-ink-3" />
              {line}
            </li>
          ))}
        </ul>
        <label htmlFor={`${id}-coc`} className="flex cursor-pointer items-start gap-3 text-[15px] leading-snug text-ink">
          <input
            id={`${id}-coc`}
            name="coc"
            type="checkbox"
            required
            aria-invalid={cocError ? true : undefined}
            aria-describedby={cocError ? `${id}-coc-error` : undefined}
            className="mt-0.5 size-5 shrink-0 cursor-pointer accent-signal"
          />
          <span>
            I have read the{" "}
            <a href="/conduct" target="_blank" rel="noopener" className="text-signal underline underline-offset-4">
              code of conduct
            </a>{" "}
            and agree to follow it.
          </span>
        </label>
        {cocError ? (
          <p id={`${id}-coc-error`} role="alert" className="text-[13px] leading-snug text-danger">
            {cocError}
          </p>
        ) : null}
      </fieldset>

      {general ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {general}
        </p>
      ) : null}

      <SubmitButton pendingLabel="Saving" className="h-12 w-full sm:w-auto sm:self-start sm:px-6">
        Continue to verification
        <ArrowRightIcon aria-hidden />
      </SubmitButton>
    </form>
  );
}
