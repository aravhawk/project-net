import type { Metadata } from "next";
import Link from "next/link";
import { AuthFrame } from "@/components/auth/frame";
import { StatusPanel } from "@/components/feedback/status-panel";
import { Button } from "@/components/ui/button";
import { ACCOUNT_DELETION_GRACE_DAYS } from "@/lib/env";

export const metadata: Metadata = { title: "Deletion scheduled", robots: { index: false, follow: false } };

/** Public confirmation shown after a member asks to delete their account and has been signed out. */
export default function AccountDeletedPage() {
  return (
    <AuthFrame line="Your account is scheduled for deletion — nothing is removed yet." width="default">
      <StatusPanel
        label="Scheduled"
        title={`Your account will be deleted in ${ACCOUNT_DELETION_GRACE_DAYS} days`}
        actions={
          <>
            <Button asChild variant="outline" className="h-11 px-5">
              <Link href="/sign-in">Sign in to cancel</Link>
            </Button>
            <Link href="/" className="inline-flex h-11 items-center px-2 text-sm text-ink-2 transition-colors hover:text-ink">
              Back to the start
            </Link>
          </>
        }
      >
        <p>You have been signed out. Nothing is removed until those {ACCOUNT_DELETION_GRACE_DAYS} days are over, so you can still change your mind.</p>
        <p className="mt-3">
          To keep your account, sign in again before then and choose Cancel deletion. After that, your profile, entries, comments, saved items and uploads are
          permanently deleted and cannot be recovered.
        </p>
      </StatusPanel>
    </AuthFrame>
  );
}
