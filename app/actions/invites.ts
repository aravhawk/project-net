"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { setDevIdentity } from "@/lib/auth/identity";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { APP_URL, clerkEnabled, devAuthEnabled } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { runForm, text, type FormState } from "@/lib/form-state";
import { sendInviteEmail } from "@/lib/invites/email";
import { issueInvite, reserveInvite, revokeInvite } from "@/lib/invites/service";
import { allowAttempt, clientKey, JOIN_SUBMIT_LIMIT } from "@/lib/invites/throttle";

/**
 * Public. Bind the visitor's email to the invitation, then hand off to authentication:
 * Clerk mode creates a Clerk invitation (the only way to reach sign-up), development mode sets a local identity.
 */
export async function startJoinAction(_prev: FormState, form: FormData): Promise<FormState> {
  const db = await getDb();
  const code = text(form, "code");
  const email = text(form, "email");

  let destination: string | null = null;
  let emailedTo: string | null = null;
  const result = await runForm(
    async () => {
      if (!(await allowAttempt(db, "join-submit", clientKey(await headers()), JOIN_SUBMIT_LIMIT))) {
        throw new UserError("Too many attempts. Try again in an hour.", "rate_limited");
      }
      const invite = await reserveInvite(db, code, email);
      const reserved = email.trim().toLowerCase();

      if (clerkEnabled) {
        const { clerkClient } = await import("@clerk/nextjs/server");
        // Clerk always emails the sign-up link (notify) and the visitor opens it from their inbox. A Clerk ticket marks
        // the address verified, so skipping the email would let anyone register an address they do not own. This is
        // what makes the email on every account a proven one, for bound and open invitations alike.
        //
        // redirectUrl must be the page that mounts <SignUp> (app/sign-up): Clerk's ticket endpoint answers 303 to
        // `<redirectUrl>?__clerk_status=sign_up&__clerk_ticket=...` and only <SignUp> consumes the ticket. After
        // sign-up that page sends the new account on to /onboarding (forceRedirectUrl).
        const notify = true;
        try {
          const invitation = await (await clerkClient()).invitations.createInvitation({
            emailAddress: reserved,
            redirectUrl: `${APP_URL}/sign-up`,
            publicMetadata: { inviteCode: invite.code },
            notify,
            ignoreExisting: true,
          });
          if (notify) {
            emailedTo = reserved;
          } else {
            if (!invitation.url) throw new Error("Clerk invitation has no url");
            destination = invitation.url;
          }
        } catch (err) {
          console.error("join: could not create Clerk invitation", err);
          throw new UserError("We couldn’t start sign up. Try again in a moment.", "handoff_failed");
        }
      } else if (devAuthEnabled) {
        await setDevIdentity(reserved);
        destination = "/onboarding";
      } else {
        throw new UserError("Sign up is not available right now.", "handoff_failed");
      }
    },
    { invalid_email: "email", email_mismatch: "email", email_unavailable: "email" },
  );

  if (!result?.ok) return result;
  if (emailedTo) return { ok: true, message: `We sent a sign-up link to ${emailedTo}. Open it from your inbox to continue. If it has not arrived in a minute or two, check your spam or promotions folder and mark it as not spam.` };
  redirect(destination ?? "/");
}

export type IssueData = { code: string; emailed: "sent" | "failed" | "none" };

const noteSchema = z.string().max(400);

export async function issueInviteAction(_prev: FormState<IssueData>, form: FormData): Promise<FormState<IssueData>> {
  const viewer = await requireActiveMember();
  const result = await runForm<IssueData>(
    async () => {
      const db = await getDb();
      const email = text(form, "email").trim();
      const invite = await issueInvite(db, viewer.id, { email: email || null, note: noteSchema.parse(text(form, "note")) });
      let emailed: IssueData["emailed"] = "none";
      if (invite.boundEmail) {
        try {
          await sendInviteEmail({ to: invite.boundEmail, inviterName: viewer.legalName, code: invite.code, expiresAt: invite.expiresAt });
          emailed = "sent";
        } catch (err) {
          console.error("invite email failed", err);
          emailed = "failed";
        }
      }
      return { code: invite.code, emailed };
    },
    { invalid_email: "email" },
  );
  if (result?.ok) {
    revalidatePath("/invites");
    revalidatePath("/", "layout");
    const { emailed } = result.data!;
    return {
      ok: true,
      data: result.data,
      message:
        emailed === "sent"
          ? "Invitation created and emailed."
          : emailed === "failed"
            ? "Invitation created, but the email could not be sent. Copy the link and send it yourself."
            : "Invitation created. Copy the link to share it.",
    };
  }
  return result;
}

export async function revokeInviteAction(inviteId: string): Promise<FormState> {
  const viewer = await requireActiveMember();
  const result = await runForm(async () => {
    await revokeInvite(await getDb(), { id: viewer.id, role: viewer.role }, z.uuid().parse(inviteId));
  });
  if (result?.ok) {
    revalidatePath("/invites");
    revalidatePath("/", "layout");
  }
  return result;
}

