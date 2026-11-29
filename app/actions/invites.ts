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
        const clerk = await clerkClient();
        // Email: Clerk emails the sign-up link and the visitor opens it from their inbox. A Clerk ticket marks the
        // address verified, so handing the link straight to the browser would let anyone register an address they do
        // not own. That is what makes the email on every account a proven one, for bound and open invitations alike.
        //
        // Google: the link goes to the browser instead, because Google is the proof. The invitation is tagged
        // `joinVia: "google"`, and registration then requires a verified Google account with this exact address
        // (emailProven in lib/auth/identity.ts), so the link alone proves nothing. It leads to /sign-up/google, not
        // /sign-up: the prebuilt <SignUp> would finish the sign-up on the ticket and never offer Google.
        //
        // Email redirectUrl must be the page that mounts <SignUp> (app/sign-up): Clerk's ticket endpoint answers 303 to
        // `<redirectUrl>?__clerk_status=sign_up&__clerk_ticket=...` and only <SignUp> consumes the ticket. After
        // sign-up that page sends the new account on to /onboarding (forceRedirectUrl).
        const viaGoogle = text(form, "via") === "google";
        try {
          // A pending invitation keeps the way it was created (link by email or by browser), so replace it: otherwise a
          // second try would reuse the other kind, and an earlier email link would stay valid next to the new one.
          const pending = await clerk.invitations.getInvitationList({ status: "pending", query: reserved, limit: 100 });
          for (const old of pending.data) {
            if (old.emailAddress.toLowerCase() === reserved) await clerk.invitations.revokeInvitation(old.id);
          }
          const invitation = await clerk.invitations.createInvitation({
            emailAddress: reserved,
            redirectUrl: `${APP_URL}${viaGoogle ? "/sign-up/google" : "/sign-up"}`,
            publicMetadata: { inviteCode: invite.code, joinVia: viaGoogle ? "google" : "email" },
            notify: !viaGoogle,
            ignoreExisting: true,
          });
          if (viaGoogle) {
            if (!invitation.url) throw new Error("Clerk invitation has no url");
            destination = invitation.url;
          } else {
            emailedTo = reserved;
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
          await sendInviteEmail({ inviteId: invite.id, to: invite.boundEmail, inviterName: viewer.legalName, code: invite.code, expiresAt: invite.expiresAt });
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

