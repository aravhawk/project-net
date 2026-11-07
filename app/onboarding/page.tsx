import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { asc, isNull } from "drizzle-orm";
import { AuthFrame, AuthHeading } from "@/components/auth/frame";
import { ProfileStep } from "@/components/auth/profile-step";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SpacesStep } from "@/components/auth/spaces-step";
import { StepProgress } from "@/components/auth/step-progress";
import { VerificationPanel } from "@/components/verify/verification-panel";
import { getIdentity, getIdentityEmail, getIdentityMetadata } from "@/lib/auth/identity";
import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { spaces, type User } from "@/lib/db/schema";
import { clerkEnabled } from "@/lib/env";
import { pick, type SearchParams } from "@/lib/feed/params";
import { memberNo } from "@/lib/format";
import { verifyFeedback } from "@/lib/identity/oauth";
import { listDomainClaims } from "@/lib/identity/verify";
import { findReservedInvite } from "@/lib/invites/service";
import { loadMemberRef } from "@/lib/members/refs";

export const metadata: Metadata = { title: "Set up your account", robots: { index: false, follow: false } };

const STEPS = ["Your details", "Verify", "Spaces"];

/**
 * One route, three steps, decided by the database: no member row yet (details), pending verification (verify),
 * active but not onboarded (spaces). The users row is the gate; this page never grants access by itself.
 */
export default async function OnboardingPage({ searchParams }: { searchParams: SearchParams }) {
  const identity = await getIdentity();
  if (!identity) redirect("/sign-in");

  const viewer = await getViewer();
  if (viewer) {
    if (viewer.status === "suspended" || viewer.status === "banned") redirect("/suspended");
    if (viewer.status === "active" && viewer.onboardedAt) redirect("/home");
    return viewer.status === "pending_verification" ? <VerifyStep viewer={viewer} searchParams={searchParams} /> : <SpacesStepPage viewer={viewer} />;
  }
  return <DetailsStep identity={identity} />;
}

async function DetailsStep({ identity }: { identity: NonNullable<Awaited<ReturnType<typeof getIdentity>>> }) {
  const db = await getDb();
  const email = await getIdentityEmail(identity);
  let invite = null;
  if (email) {
    const meta = await getIdentityMetadata(identity);
    const code = typeof meta.inviteCode === "string" ? meta.inviteCode : null;
    invite = (code ? await findReservedInvite(db, { email, code }) : null) ?? (await findReservedInvite(db, { email }));
  }

  if (!invite) {
    return (
      <AuthFrame line="Membership is by invitation." width="default">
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
      line="Your name, a handle, and one verified account."
      detail="That is all it takes to join. Verification confirms the name you register is yours."
      width="wide"
    >
      <StepProgress steps={STEPS} current={0} className="mb-10" />
      <AuthHeading title="Introduce yourself" eyebrow={`Invited by ${invite.issuer.legalName}, Member ${memberNo(invite.issuer.memberNo)}`}>
        <p>Members use their official names here, so people know who is behind the work.</p>
      </AuthHeading>
      <ProfileStep />
    </AuthFrame>
  );
}

async function VerifyStep({ viewer, searchParams }: { viewer: User; searchParams: SearchParams }) {
  const sp = await searchParams;
  const db = await getDb();
  const claims = await listDomainClaims(db, viewer.id);
  const feedback = verifyFeedback({
    verified: pick(sp.verified),
    verify_error: pick(sp.verify_error),
    provider: pick(sp.provider),
  });

  return (
    <AuthFrame
      line="One verified account confirms who you are."
      detail="Your name is compared with the name on the account you connect. A difference never rejects you. A person looks at it."
      width="wide"
      headerAction={<SignOutButton clerk={clerkEnabled} variant="ghost" size="sm" />}
    >
      <StepProgress steps={STEPS} current={1} className="mb-10" />
      <AuthHeading title="Verify your identity" eyebrow={`Registered as ${viewer.legalName}`}>
        <p>Connect one account that shows your name. Your account activates as soon as it is confirmed, and you can add the others later in settings.</p>
      </AuthHeading>
      <VerificationPanel next="/onboarding" claims={claims} feedback={feedback} />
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
      line="You are in. Choose where to start."
      detail="Spaces shape your Following feed. You can join or leave any of them later."
      width="wide"
    >
      <StepProgress steps={STEPS} current={2} className="mb-10" />
      <AuthHeading title="Choose your spaces" eyebrow={`Member ${memberNo(viewer.memberNo)}`}>
        <p>
          Every entry belongs to one space.
          {inviter ? ` You already follow ${inviter.legalName}, who invited you.` : ""}
          {viewer.nameStatus === "pending"
            ? " A moderator will take a quick look at your name. You can use the network while that happens."
            : ""}
        </p>
      </AuthHeading>
      <SpacesStep spaces={rows} />
    </AuthFrame>
  );
}
