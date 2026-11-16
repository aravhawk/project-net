"use client";

import { useEffect, useRef, useState } from "react";
import { useClerk } from "@clerk/nextjs";
import { useSignUp } from "@clerk/nextjs/legacy";
import { GoogleLogoIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

const CALLBACK = "/sign-up/google/callback";
const DONE = "/onboarding";

/** Link Google to the account that is signed in now, then come back to onboarding. */
export async function linkGoogle(user: NonNullable<ReturnType<typeof useClerk>["user"]>) {
  const account = await user.createExternalAccount({ strategy: "oauth_google", redirectUrl: DONE });
  const url = account.verification?.externalVerificationRedirectURL;
  if (!url) throw new Error("Google did not return a sign-in address");
  window.location.assign(url.toString());
}

/**
 * Landing page of a "Continue with Google" invitation. The ticket is taken here, not by <SignUp>, so that Google is
 * part of the same sign-up. Either Clerk asks for more (carry on into Google with the ticket) or the ticket alone
 * completes the account (then link Google to it). Registration only goes ahead with a verified Google account for
 * the invited address (emailProven in lib/auth/identity.ts), so this page proves nothing by itself. A session it starts
 * before that proof is not trusted by itself (googleJoinDecision in lib/auth/identity.ts).
 */
export function GoogleJoin({ ticket }: { ticket: string | null }) {
  const { isLoaded, signUp, setActive } = useSignUp();
  const clerk = useClerk();
  const started = useRef(false);
  const [failed, setFailed] = useState(!ticket);

  useEffect(() => {
    if (!isLoaded || !ticket || started.current) return;
    started.current = true;
    (async () => {
      try {
        const attempt = await signUp.create({ strategy: "ticket", ticket });
        if (attempt.status === "complete") {
          await setActive({ session: attempt.createdSessionId });
          if (!clerk.user) throw new Error("No session after sign-up");
          await linkGoogle(clerk.user);
          return;
        }
        await attempt.authenticateWithRedirect({
          strategy: "oauth_google",
          continueSignUp: true,
          redirectUrl: CALLBACK,
          redirectUrlComplete: DONE,
        });
      } catch (err) {
        console.error("google join failed", err);
        setFailed(true);
      }
    })();
  }, [isLoaded, ticket, signUp, setActive, clerk]);

  if (failed) {
    return (
      <div role="alert" className="grid gap-4">
        <p className="text-[15px] leading-relaxed text-ink-2">
          We couldn’t continue with Google. The link may have been used already. Open your invitation again to start over.
        </p>
        <Button asChild variant="outline" size="sm" className="justify-self-start">
          <Link href="/sign-up">Back to your invitation</Link>
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-4">
      <p role="status" className="inline-flex items-center gap-2 text-[15px] text-ink-2">
        <GoogleLogoIcon aria-hidden className="size-4" /> Taking you to Google
      </p>
      {/* Clerk's bot protection shows its challenge here when it is unsure. Without this element it falls back to an
          invisible check that blocks a flagged visitor outright, with no way to prove they are human. */}
      <div id="clerk-captcha" />
    </div>
  );
}

/** Shown in onboarding when the account exists but its address is not yet confirmed with Google. */
export function ConfirmWithGoogle() {
  const clerk = useClerk();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="grid gap-3">
      <Button
        variant="signal"
        size="lg"
        disabled={busy || !clerk.user}
        onClick={async () => {
          if (!clerk.user) return;
          setBusy(true);
          setError(false);
          try {
            await linkGoogle(clerk.user);
          } catch (err) {
            console.error("google link failed", err);
            setBusy(false);
            setError(true);
          }
        }}
        className="justify-self-start"
      >
        <GoogleLogoIcon aria-hidden /> Confirm with Google
      </Button>
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          We couldn’t reach Google. Try again.
        </p>
      ) : null}
    </div>
  );
}
