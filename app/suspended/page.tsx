import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/frame";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { StatusPanel } from "@/components/feedback/status-panel";
import { getIdentity } from "@/lib/auth/identity";
import { getViewer } from "@/lib/auth/viewer";
import { clerkEnabled } from "@/lib/env";

export const metadata: Metadata = { title: "Account unavailable", robots: { index: false, follow: false } };

export default async function SuspendedPage() {
  if (!(await getIdentity())) redirect("/sign-in");
  const viewer = await getViewer();
  if (!viewer) redirect("/onboarding");
  if (viewer.status === "active") redirect("/home");
  if (viewer.status === "pending_verification") redirect("/onboarding");

  const banned = viewer.status === "banned";
  const support = process.env.SUPPORT_EMAIL;

  return (
    <AuthFrame line="Your account is not available right now." width="default">
      <StatusPanel
        label={banned ? "Removed" : "Suspended"}
        title={banned ? "This account has been removed" : "This account is suspended"}
        actions={<SignOutButton clerk={clerkEnabled} />}
      >
        <p>
          {banned
            ? "A moderator removed this account for breaking the code of conduct. Your work is no longer visible to other members."
            : "A moderator suspended this account. While it is suspended your profile and work are hidden, and you cannot post or invite."}
        </p>
        <p className="mt-3">
          If you think this is a mistake, you can appeal
          {support ? (
            <>
              {" "}
              by writing to{" "}
              <a href={`mailto:${support}`} className="text-signal underline underline-offset-4">
                {support}
              </a>
              .
            </>
          ) : (
            " by replying to the message that told you about this decision."
          )}
        </p>
      </StatusPanel>
    </AuthFrame>
  );
}
