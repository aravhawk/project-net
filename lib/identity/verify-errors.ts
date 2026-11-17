/**
 * What can go wrong when a member connects GitHub or ORCID, and the code that names it.
 *
 * Pure (no server imports) so the settings page, the onboarding page, the bug report form and the tests share one table.
 * Each outcome has a short stable code the member sees ("Error V110"), the same code appears in the admin audit log
 * (`verification.fail`), and the table in docs/deployment.md explains what each one means and what to check. The slug is
 * what travels in the flash cookie (lib/identity/verify-flash.ts); the code is for people.
 */
export type VerifyErrorSlug = "denied" | "state" | "used" | "reused" | "rejected" | "unreachable" | "profile" | "blocked" | "unavailable" | "failed";

export type VerifyErrorInfo = {
  /** Stable. Never reuse a code for a different problem. */
  code: string;
  /** Offer "Report this error" (a member's own choice; nothing is sent automatically). Off where the member can fix it themselves. */
  report: boolean;
  /** What the member reads. Plain, calm, says what to do. */
  message: (provider: string) => string;
  /** What it means for whoever runs the site (docs/deployment.md, the audit log). */
  meaning: string;
};

export const VERIFY_ERRORS: Record<VerifyErrorSlug, VerifyErrorInfo> = {
  denied: {
    code: "V101",
    report: false,
    message: (p) => `You declined access on ${p}. Nothing was connected.`,
    meaning: "The member pressed Cancel or Deny on the provider's page.",
  },
  state: {
    code: "V102",
    report: false,
    message: () => "That sign-in link expired. Start again from the button below.",
    meaning: "The sign-in took longer than 10 minutes, was opened in another browser, or the cookie was lost.",
  },
  used: {
    code: "V103",
    report: false,
    message: (p) =>
      `That ${p} account is already linked to another member. If it is yours, sign in to that member, disconnect it under Settings and Identity, then connect it here.`,
    meaning: "One GitHub or ORCID account can verify one member. It is linked to a different member.",
  },
  reused: {
    code: "V113",
    report: false,
    message: (p) => `That ${p} sign-in was already used. If ${p} shows as connected below, you are done. Otherwise start again from the button.`,
    meaning:
      "The provider said the one-time sign-in code was already redeemed or has expired (GitHub: bad_verification_code; ORCID: invalid_grant, \"Reused authorization code\"). Usually the same sign-in arrived twice; when the member already has the account connected, the site shows success and no error.",
  },
  rejected: {
    code: "V110",
    report: true,
    message: (p) => `${p} did not accept the sign-in. Start again from the button below.`,
    meaning:
      "The provider refused to exchange the sign-in code. Usual causes: the client secret in Netlify is wrong or was regenerated, the callback URL on the provider's app does not match NEXT_PUBLIC_APP_URL, or the code was reused.",
  },
  unreachable: {
    code: "V111",
    report: true,
    message: (p) => `We could not reach ${p}. Try again in a moment.`,
    meaning: "The request to the provider timed out or the network failed. Usually brief; check the provider's status page.",
  },
  profile: {
    code: "V112",
    report: true,
    message: (p) => `We could not read your ${p} profile. Try again in a moment.`,
    meaning: "The provider accepted the sign-in but returned a profile or response we could not use (or was rate limited).",
  },
  blocked: {
    code: "V120",
    report: true,
    message: () => "This account can’t add verifications right now.",
    meaning: "The member's account is suspended or banned, or its record could not be found.",
  },
  unavailable: {
    code: "V121",
    report: true,
    message: (p) => `Connecting ${p} is not set up on this site yet.`,
    meaning: "The provider's client ID or secret is not set for this deploy (and Functions scope) in Netlify.",
  },
  failed: {
    code: "V190",
    report: true,
    message: (p) => `We couldn’t complete the connection with ${p}. Try again in a moment.`,
    meaning: "An error on our side after the provider answered (for example a database error). The audit log entry names the error type.",
  },
};

export const isVerifyErrorSlug = (v: unknown): v is VerifyErrorSlug => typeof v === "string" && Object.hasOwn(VERIFY_ERRORS, v);

/** Codes that are a failure on the site's side (or its provider setup), which the audit log records for administrators. */
export const AUDITED_VERIFY_ERRORS: readonly VerifyErrorSlug[] = ["reused", "rejected", "unreachable", "profile", "blocked", "unavailable", "failed"];

export const slugForCode = (code: string | null | undefined): VerifyErrorSlug | null =>
  (Object.keys(VERIFY_ERRORS) as VerifyErrorSlug[]).find((s) => VERIFY_ERRORS[s].code === code) ?? null;

export type VerifyProvider = "github" | "orcid";
export const isVerifyProvider = (v: unknown): v is VerifyProvider => v === "github" || v === "orcid";

/** The link behind "Report this error": the bug report form, pre-filled from the code and provider only. */
export function reportErrorHref(slug: VerifyErrorSlug, provider: VerifyProvider): string {
  return `/report-bug?error=${VERIFY_ERRORS[slug].code}&provider=${provider}`;
}
