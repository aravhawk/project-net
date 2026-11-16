import { AuthenticateWithRedirectCallback } from "@clerk/nextjs";

/** Where Google sends the visitor back to; Clerk finishes the sign-up and moves on to onboarding. */
export default function GoogleCallbackPage() {
  return (
    <AuthenticateWithRedirectCallback
      signInForceRedirectUrl="/onboarding"
      signUpForceRedirectUrl="/onboarding"
      continueSignUpUrl="/sign-up/google"
    />
  );
}
