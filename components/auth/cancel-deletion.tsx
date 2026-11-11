"use client";

import { useActionState } from "react";
import { cancelDeletionAction } from "@/app/actions/account";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";

/** Keep the account: clears the pending deletion and returns to the app. */
export function CancelDeletionForm() {
  const [state, action] = useActionState(async () => cancelDeletionAction(), null);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <SubmitButton pendingLabel="Cancelling" className="h-11 px-5">
        Cancel deletion
      </SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}
