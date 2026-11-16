import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { asc, isNull } from "drizzle-orm";
import { ConfirmWithGoogle } from "@/components/auth/google-join";
import { AuthFrame, AuthHeading } from "@/components/auth/frame";
import { ProfileStep } from "@/components/auth/profile-step";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Button } from "@/components/ui/button";
import { SpacesStep } from "@/components/auth/spaces-step";
import { StepProgress } from "@/components/auth/step-progress";
import { VerificationPanel } from "@/components/verify/verification-panel";
import { getIdentity, getIdentityMetadata, getIdentityProof } from "@/lib/auth/identity";
import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { spaces, type User } from "@/lib/db/schema";
import { clerkEnabled } from "@/lib/env";
import { pick, type SearchParams } from "@/lib/feed/params";
import { memberNo } from "@/lib/format";
import { verifyFeedback } from "@/lib/identity/oauth";
import { decodeVerifyFlash, VERIFY_FLASH_COOKIE } from "@/lib/identity/verify-flash";
import { listDomainClaims, listVerifications } from "@/lib/identity/verify";
import { findReservedInvite } from "@/lib/invites/service";
import { loadMemberRef } from "@/lib/members/refs";

export const metadata: Metadata = { title: "Set up your account", robots: { index: false, follow: false } };

const STEPS = ["You", "Verify", "Spaces", "Basics"];

/**
 * One route, three steps, decided by the database: no member row yet (details), registered but with nothing verified
 * yet (an optional verify step, skipped with ?step=spaces), then spaces. Members are active from registration;
 * verifying only earns the checkmark. The users row is the gate; this page never grants access by itself.
 */
export default async function OnboardingPage({ searchParams }: { searchParams: SearchParams }) {
  const identity = await getIdentity();
  if (!identity) redirect("/sign-in");

  const viewer = await getViewer();
  if (viewer) {
    if (viewer.status === "suspended" || viewer.status === "banned") redirect("/suspended");
    if (viewer.status === "active" && viewer.onboardedAt) redirect("/home");
    const sp = await searchParams;
    const verified = (await listVerifications(await getDb(), viewer.id)).length > 0;
    return !verified && pick(sp.step) !== "spaces" ? <VerifyStep viewer={viewer} /> : <SpacesStepPage viewer={viewer} />;
  }
  return <DetailsStep identity={identity} />;
}

async function DetailsStep({ identity }: { identity: NonNullable<Awaited<ReturnType<typeof getIdentity>>> }) {
  const db = await getDb();
  const { email, proven } = await getIdentityProof(identity);
  if (email && !proven) {
    return (
      <AuthFrame line="Confirm your email, then add your name." width="narrow">
        <AuthHeading title="Confirm your email with Google">
          <p>
            You chose to continue with Google. Connect the Google account that uses {email} to finish creating your
            account.
          </p>
        </AuthHeading>
        <ConfirmWithGoogle />
        <div className="mt-8 border-t border-rule pt-6">
          <SignOutButton clerk={clerkEnabled} />
        </div>
      </AuthFrame>
    );
  }
  let invite = null;
  if (email) {
    const meta = await getIdentityMetadata(identity);
    const code = typeof meta.inviteCode === "string" ? meta.inviteCode : null;
    invite = (code ? await findReservedInvite(db, { email, code }) : null) ?? (await findReservedInvite(db, { email }));
  }

  if (!invite) {
    return (
      <AuthFrame line="An account starts from an invitation." width="default">
        <AuthHeading title="No invitation is linked to this account">
          <p>
            An account here starts from an invitation link. If someone invited you, open their link again and use the
            email address it was sent to. If you already have an account, sign in with that address instead.
          </p>
        </AuthHeading>
        <div className="flex flex-wrap items-center gap-3 border-t border-rule pt-6">
          <SignOutButton clerk={clerkEnabled} />
          <Link href="/" className="inline-flex h-9 items-center px-2 text-sm text-ink-2 transition-colors hover:text-ink">
            Back to the start
          </Link>
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      line="Your name goes on everything you post."
      width="wide"
    >
      <StepProgress steps={STEPS} current={0} className="mb-10" />
      <AuthHeading title="Introduce yourself" eyebrow={`Invited by ${invite.issuer.legalName}, Member ${memberNo(invite.issuer.memberNo)}`} />
      <ProfileStep />
    </AuthFrame>
  );
}

async function VerifyStep({ viewer }: { viewer: User }) {
  const db = await getDb();
  const claims = await listDomainClaims(db, viewer.id);
  // What a sign-in just did, left by the callback in a short-lived cookie (the notice clears it).
  const feedback = verifyFeedback(decodeVerifyFlash((await cookies()).get(VERIFY_FLASH_COOKIE)?.value));

  return (
    <AuthFrame
      line="A connected account confirms your name."
      width="wide"
      headerAction={<SignOutButton clerk={clerkEnabled} variant="ghost" size="sm" />}
    >
      <StepProgress steps={STEPS} current={1} className="mb-10" />
      <AuthHeading title="Get your verified checkmark" eyebrow={`Registered as ${viewer.legalName}`}>
        <p>
          Optional. Connect GitHub, ORCID or a domain you own and a checkmark appears next to your name. If the names
          differ, a person takes a look; nothing is rejected automatically. You can do this any time in Settings.
        </p>
      </AuthHeading>
      <VerificationPanel next="/onboarding" claims={claims} feedback={feedback} />
      <div className="mt-8 border-t border-rule pt-6">
        <Button asChild variant="ghost" size="lg" className="h-11">
          <Link href="/onboarding?step=spaces">Skip for now</Link>
        </Button>
      </div>
    </AuthFrame>
  );
}

async function SpacesStepPage({ viewer }: { viewer: User }) {
  const db = await getDb();
  const [rows, inviter] = await Promise.all([
    db
      .select({ id: spaces.id, name: spaces.name, description: spaces.description })
      .from(spaces)
      .where(isNull(spaces.archivedAt))
      .orderBy(asc(spaces.position), asc(spaces.name)),
    viewer.invitedById ? loadMemberRef(db, viewer.invitedById) : Promise.resolve(null),
  ]);

  return (
    <AuthFrame
      line="You’re in."
      width="wide"
    >
      <StepProgress steps={STEPS} current={2} className="mb-10" />
      <AuthHeading title="Choose your spaces" eyebrow={`Member ${memberNo(viewer.memberNo)}`}>
        <p>
          Join the ones you work in. You can change this any time.
          {inviter ? ` You already follow ${inviter.legalName}.` : ""}
          {viewer.nameStatus === "pending" ? " A moderator will take a quick look at your name in the meantime." : ""}
        </p>
      </AuthHeading>
      <SpacesStep spaces={rows} />
    </AuthFrame>
  );
}
