import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/frame";
import { CancelDeletionForm } from "@/components/auth/cancel-deletion";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { StatusPanel } from "@/components/feedback/status-panel";
import { Button } from "@/components/ui/button";
import { deletionDate } from "@/lib/account/deletion";
import { getIdentity } from "@/lib/auth/identity";
import { getViewer } from "@/lib/auth/viewer";
import { clerkEnabled } from "@/lib/env";
import { longDate } from "@/lib/format";

export const metadata: Metadata = { title: "Deletion scheduled", robots: { index: false, follow: false } };

/**
 * Where a member lands after signing in during the 30 day grace period. Every member page redirects here
 * (requireMember), so the only things possible are cancelling, downloading their data, or signing out.
 */
export default async function DeletionPendingPage() {
  if (!(await getIdentity())) redirect("/sign-in");
  const viewer = await getViewer();
  if (!viewer) redirect("/onboarding");
  if (viewer.status === "suspended" || viewer.status === "banned") redirect("/suspended");
  if (!viewer.deletionRequestedAt) redirect("/home");

  return (
    <AuthFrame line="Nothing is removed until the date shown." detail="You can change your mind at any time before then." width="default">
      <StatusPanel
        label="Scheduled"
        title="Your account is scheduled for deletion"
        actions={
          <>
            <CancelDeletionForm />
            <Button asChild variant="outline" className="h-11 px-5">
              <a href="/api/account/export" download>
                Download your data
              </a>
            </Button>
            <SignOutButton clerk={clerkEnabled} variant="ghost" />
          </>
        }
      >
        <p>
          It will be permanently deleted on <span className="font-medium text-ink">{longDate(deletionDate(viewer.deletionRequestedAt))}</span>. Until then you
          can cancel and carry on as before.
        </p>
        <p className="mt-3">
          Invitations you had open were cancelled. Once the account is deleted, your profile, entries, comments, saved items and uploads cannot be recovered.
        </p>
      </StatusPanel>
    </AuthFrame>
  );
}
