"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cancelAccountDeletion, requestAccountDeletion } from "@/lib/account/deletion";
import { sendDeletionNotice } from "@/lib/account/email";
import { clearDevIdentity, getIdentity } from "@/lib/auth/identity";
import { getViewer, requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { clerkEnabled } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { runForm, text, type FormState } from "@/lib/form-state";
import { allowAttempt } from "@/lib/invites/throttle";

export type DeleteAccountData = { signOut: boolean };

/**
 * Settings > Delete account. The member confirms by typing their handle. Nothing is removed now: this starts the 30 day
 * grace period (SPEC §9). With development auth the session ends here and the member lands on the confirmation page.
 * With Clerk the client signs out right after a successful result, because the Clerk session lives in the browser.
 */
export async function deleteAccountAction(_prev: FormState<DeleteAccountData>, form: FormData): Promise<FormState<DeleteAccountData>> {
  const viewer = await requireActiveMember();
  const result = await runForm<DeleteAccountData>(
    async () => {
      const db = await getDb();
      if (!(await allowAttempt(db, "account-delete", viewer.id, { max: 10, windowSec: 3600 }))) {
        throw new UserError("Too many attempts. Try again in an hour.", "rate_limited");
      }
      const typed = text(form, "confirm").trim().replace(/^@/, "").toLowerCase();
      if (typed !== viewer.handle) throw new UserError("That is not your handle. Type it exactly as shown.", "confirm_mismatch");
      const { deletesOn, alreadyRequested } = await requestAccountDeletion(db, viewer.id, { source: "member" });
      if (!alreadyRequested) {
        try {
          await sendDeletionNotice({ userId: viewer.id, to: viewer.email, deletesOn });
        } catch (err) {
          // The request stands even if the confirmation email fails.
          console.error("account deletion notice failed", err);
        }
      }
      return { signOut: true };
    },
    { confirm_mismatch: "confirm" },
  );
  if (!result?.ok) return result;
  if (!clerkEnabled) {
    await clearDevIdentity();
    redirect("/account/deleted");
  }
  return result;
}

/** The member signed back in during the grace period and chose to keep the account. */
export async function cancelDeletionAction(): Promise<FormState> {
  const identity = await getIdentity();
  if (!identity) redirect("/sign-in");
  const viewer = await getViewer();
  if (!viewer) redirect("/onboarding");
  const result = await runForm(async () => {
    await cancelAccountDeletion(await getDb(), viewer.id);
  });
  if (!result?.ok) return result;
  revalidatePath("/", "layout");
  redirect("/home");
}
