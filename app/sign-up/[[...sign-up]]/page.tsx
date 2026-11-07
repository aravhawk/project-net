import type { Metadata } from "next";
import Link from "next/link";
import { SignUp } from "@clerk/nextjs";
import { AuthFrame, AuthHeading } from "@/components/auth/frame";
import { TicketCodeEntry } from "@/components/invite/ticket";
import { clerkAppearance } from "@/lib/clerk-appearance";
import { clerkEnabled } from "@/lib/env";
import { pick, type SearchParams } from "@/lib/feed/params";

export const metadata: Metadata = { title: "Join", robots: { index: false, follow: false } };

/**
 * Sign-up is only reachable with an invitation ticket (or while a Clerk sign-up step is in progress, which is a deeper
 * path under /sign-up). Everyone else sees the invitation notice and a code field that leads to /join/<code>.
 */
export default async function SignUpPage({
  params,
  searchParams,
}: {
  params: Promise<{ "sign-up"?: string[] }>;
  searchParams: SearchParams;
}) {
  const [{ "sign-up": segments }, sp] = await Promise.all([params, searchParams]);
  const inFlow = Boolean(pick(sp.__clerk_ticket)) || (segments?.length ?? 0) > 0;

  if (clerkEnabled && inFlow) {
    return (
      <AuthFrame line="Welcome. Let's set you up." width="narrow">
        <AuthHeading title="Create your account">
          <p>Confirm your email to continue. Next you will add your name and verify it.</p>
        </AuthHeading>
        <SignUp routing="path" path="/sign-up" signInUrl="/sign-in" forceRedirectUrl="/onboarding" appearance={clerkAppearance} />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      line="Membership is by invitation."
      detail="Every member was invited by someone who vouches for them. Ask a member for a code, or open the link they sent you."
      width="default"
    >
      <AuthHeading title="Membership is by invitation">
        <p>Enter the code from your invitation. You can also paste the full link.</p>
      </AuthHeading>
      <TicketCodeEntry />
      <p className="mt-10 border-t border-rule pt-5 text-[15px] text-ink-2">
        Already a member?{" "}
        <Link href="/sign-in" className="text-signal underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </AuthFrame>
  );
}
