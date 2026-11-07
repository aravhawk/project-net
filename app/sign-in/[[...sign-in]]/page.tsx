import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { asc } from "drizzle-orm";
import { SignIn } from "@clerk/nextjs";
import { AuthFrame, AuthHeading } from "@/components/auth/frame";
import { DevSignIn } from "@/components/auth/dev-sign-in";
import { getIdentity } from "@/lib/auth/identity";
import { clerkAppearance } from "@/lib/clerk-appearance";
import { getDb } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { clerkEnabled, devAuthEnabled } from "@/lib/env";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

export default async function SignInPage() {
  // Anyone already signed in goes through the gate: /home sends them on to onboarding if they are not set up yet.
  if (await getIdentity()) redirect("/home");

  const members = devAuthEnabled
    ? await (await getDb())
        .select({ email: users.email, legalName: users.legalName, handle: users.handle, memberNo: users.memberNo, status: users.status })
        .from(users)
        .orderBy(asc(users.memberNo))
        .limit(60)
    : [];

  return (
    <AuthFrame line="Welcome back to the work." width="narrow">
      <AuthHeading title="Sign in">
        <p>{clerkEnabled ? "Use a passkey, an email link or Google. There are no passwords." : "Local development sign-in."}</p>
      </AuthHeading>
      {clerkEnabled ? (
        <SignIn routing="path" path="/sign-in" signUpUrl="/sign-up" fallbackRedirectUrl="/home" appearance={clerkAppearance} />
      ) : devAuthEnabled ? (
        <DevSignIn members={members} />
      ) : (
        <p className="text-[15px] leading-relaxed text-ink-2">Sign in is not available right now. Try again in a moment.</p>
      )}
      <p className="mt-10 border-t border-rule pt-5 text-[15px] text-ink-2">
        New here? Membership is by invitation.{" "}
        <Link href="/sign-up" className="text-signal underline underline-offset-4">
          Enter your code
        </Link>
      </p>
    </AuthFrame>
  );
}
