import type { Metadata } from "next";
import { AuthFrame, AuthHeading } from "@/components/auth/frame";
import { GoogleJoin } from "@/components/auth/google-join";
import { pick, type SearchParams } from "@/lib/feed/params";

export const metadata: Metadata = { title: "Join with Google", robots: { index: false, follow: false } };

/** Landing page of a "Continue with Google" invitation link (see startJoinAction). */
export default async function GoogleJoinPage({ searchParams }: { searchParams: SearchParams }) {
  const ticket = pick((await searchParams).__clerk_ticket) ?? null;
  return (
    <AuthFrame line="Confirm your email, then add your name." width="narrow">
      <AuthHeading title="Continue with Google">
        <p>Use the Google account with the email address your invitation was sent to.</p>
      </AuthHeading>
      <GoogleJoin ticket={ticket} />
    </AuthFrame>
  );
}
