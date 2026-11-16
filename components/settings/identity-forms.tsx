"use client";

import { useActionState, useId } from "react";
import { changeHandleAction, changeNameAction } from "@/app/actions/settings";
import { HandleField } from "@/components/auth/handle-field";
import { fieldError, formError, FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field, Input } from "@/components/ui/field";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";

const unlockDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

/** Change the official name. Re-checked every time, once per 90 days. `lockedUntil` is an ISO date or null. */
export function NameForm({ legalName, lockedUntil }: { legalName: string; lockedUntil: string | null }) {
  const [state, action] = useActionState(changeNameAction, null);
  useFormHaptics(state);
  const id = useId();
  const error = fieldError(state, "legalName");
  const general = formError(state, ["legalName"]);
  const locked = Boolean(lockedUntil);

  return (
    <form action={action} noValidate className="grid gap-4">
      <Field
        label="Official full name"
        htmlFor={`${id}-name`}
        hint={
          locked
            ? `You can change your name again after ${unlockDate(lockedUntil!)}.`
            : "Changes are checked against your connected accounts, and a moderator reviews any that do not match. You can change it once every 90 days."
        }
        error={error}
      >
        <Input
          id={`${id}-name`}
          name="legalName"
          defaultValue={legalName}
          autoComplete="name"
          maxLength={100}
          disabled={locked}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-name-hint${error ? ` ${id}-name-error` : ""}`}
          className="h-11"
        />
      </Field>
      {general ? (
        <p role="alert" className="text-[13px] text-danger">
          {general}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <SubmitButton variant="outline" size="default" pendingLabel="Saving" disabled={locked} className="h-10 px-5">
          Change name
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

/** Change the handle. Screened like a new one, once per 90 days. */
export function HandleForm({ handle, lockedUntil }: { handle: string; lockedUntil: string | null }) {
  const [state, action] = useActionState(changeHandleAction, null);
  useFormHaptics(state);
  const id = useId();
  const general = formError(state, ["handle"]);
  const locked = Boolean(lockedUntil);

  return (
    <form action={action} noValidate className="grid gap-4">
      <HandleField
        id={`${id}-handle`}
        defaultValue={handle}
        disabled={locked}
        hint={
          locked
            ? `You can change your handle again after ${unlockDate(lockedUntil!)}.`
            : "Old profile links stop working when you change it. You can change it once every 90 days."
        }
        error={fieldError(state, "handle")}
      />
      {general ? (
        <p role="alert" className="text-[13px] text-danger">
          {general}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <SubmitButton variant="outline" size="default" pendingLabel="Saving" disabled={locked} className="h-10 px-5">
          Change handle
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
