"use client";

import { useActionState, useEffect, useId } from "react";
import { useClerk } from "@clerk/nextjs";
import { forgetPushOnSignOut } from "@/lib/push/client";
import { useRouter } from "next/navigation";
import { deleteAccountAction } from "@/app/actions/account";
import { fieldError, formError, FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field, Input } from "@/components/ui/field";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";

/** With Clerk the session lives in the browser, so sign out once the server has recorded the request. */
function ClerkSignOutAfterDelete() {
  const { signOut } = useClerk();
  const router = useRouter();
  useEffect(() => {
    const done = "/account/deleted";
    // If Clerk cannot end the session, still show the confirmation: the server already gates every member page.
    forgetPushOnSignOut()
      .then(() => signOut({ redirectUrl: done }))
      .catch(() => router.replace(done));
  }, [signOut, router]);
  return <p role="status" className="text-[13px] text-ink-2">Signing you out.</p>;
}

/**
 * Delete account: confirm by typing the handle. Starts a 30 day grace period; nothing is removed immediately.
 * `clerk` comes from the server (`clerkEnabled`).
 */
export function DeleteAccountForm({ handle, clerk }: { handle: string; clerk: boolean }) {
  const [state, action] = useActionState(deleteAccountAction, null);
  useFormHaptics(state);
  const id = useId();
  const error = fieldError(state, "confirm");
  const general = formError(state, ["confirm"]);
  const done = Boolean(state?.ok && state.data?.signOut);

  if (done && clerk) return <ClerkSignOutAfterDelete />;

  return (
    <form action={action} noValidate className="grid gap-4">
      <Field
        label="Type your handle to confirm"
        htmlFor={`${id}-confirm`}
        hint={
          <>
            Type <span className="font-mono text-ink-2">@{handle}</span> to confirm.
          </>
        }
        error={error}
      >
        <Input
          id={`${id}-confirm`}
          name="confirm"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-confirm-hint${error ? ` ${id}-confirm-error` : ""}`}
          className="h-11 font-mono"
        />
      </Field>
      {general ? (
        <p role="alert" className="text-[13px] text-danger">
          {general}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <SubmitButton variant="destructive" size="default" pendingLabel="Deleting" data-haptic="heavy" className="h-10 px-5">
          Delete my account
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
