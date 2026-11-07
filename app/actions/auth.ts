"use server";

import { redirect } from "next/navigation";
import { setDevIdentity } from "@/lib/auth/identity";
import { devAuthEnabled } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { runForm, text, type FormState } from "@/lib/form-state";
import { normalizeEmail } from "@/lib/invites/service";

/** Development auth only: start a local cookie identity for an email, then let the gate decide where it goes. */
export async function devSignInAction(_prev: FormState, form: FormData): Promise<FormState> {
  const result = await runForm(async () => {
    if (!devAuthEnabled) throw new UserError("Not available.", "not_allowed");
    const email = normalizeEmail(text(form, "memberEmail") || text(form, "email"));
    if (!email) throw new UserError("Enter a valid email address.", "invalid_email");
    await setDevIdentity(email);
  }, { invalid_email: "email" });
  if (!result?.ok) return result;
  redirect("/home");
}
