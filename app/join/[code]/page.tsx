import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthFrame, AuthHeading } from "@/components/auth/frame";
import { JoinForm } from "@/components/invite/join-form";
import { Ticket, TicketCodeEntry } from "@/components/invite/ticket";
import { Button } from "@/components/ui/button";
import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { clerkEnabled } from "@/lib/env";
import { INVALID_INVITE_MESSAGE, lookupInviteForJoin } from "@/lib/invites/service";
import { allowAttempt, clientKey, JOIN_VIEW_LIMIT } from "@/lib/invites/throttle";

export const metadata: Metadata = { title: "Your invitation", robots: { index: false, follow: false } };

const LINE = "Every member here was vouched for by someone.";

export default async function JoinPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const viewer = await getViewer();
  if (viewer?.status === "active") redirect("/home");

  const db = await getDb();
  const allowed = await allowAttempt(db, "join-view", clientKey(await headers()), JOIN_VIEW_LIMIT);
  // One uniform answer for anything that is not a usable invitation: unknown, used, expired, revoked, or throttled.
  const invite = allowed ? await lookupInviteForJoin(db, code) : null;

  if (!invite) {
    return (
      <AuthFrame line={LINE} width="default">
        <AuthHeading title="This invitation can’t be used">
          <p>{allowed ? INVALID_INVITE_MESSAGE : "Too many attempts from this connection. Try again in an hour."}</p>
        </AuthHeading>
        <div className="grid gap-8 border-t border-rule pt-6">
          <div>
            <p className="mb-3 text-sm font-medium text-ink">Try a different code</p>
            <TicketCodeEntry />
          </div>
          <p className="text-[15px] text-ink-2">
            Already a member?{" "}
            <Link href="/sign-in" className="text-signal underline underline-offset-4">
              Sign in
            </Link>
          </p>
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      line={LINE}
      detail="Everyone here uses their real name. Connect GitHub, ORCID or a domain for a verified checkmark."
      width="default"
      headerAction={
        <Button asChild variant="ghost" size="sm">
          <Link href="/sign-in">Sign in</Link>
        </Button>
      }
    >
      <AuthHeading title="You have been invited" eyebrow="Invitation">
        <p>
          {invite.issuer.legalName} invited you to The Project Network. Confirm your email address, with a link or with
          Google, to start setting up your account.
        </p>
      </AuthHeading>
      <Ticket
        variant="display"
        code={invite.code}
        inviterName={invite.issuer.legalName}
        inviterNo={invite.issuer.memberNo}
        expiresAt={invite.expiresAt}
      />
      <JoinForm code={invite.code} boundEmail={invite.boundEmail} google={clerkEnabled} />
    </AuthFrame>
  );
}
