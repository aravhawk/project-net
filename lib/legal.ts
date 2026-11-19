/** Shared by the terms of service, the privacy policy and the sign-up form. Change the date when either document changes. */
export const LEGAL_UPDATED = "November 19, 2026";

/** Youngest age at which anyone may hold an account. Mirrors MIN_AGE in lib/identity/register.ts. */
export const LEGAL_MIN_AGE = 13;

/** Where members write about the terms, privacy and their data. The same address suspended members are told to use. */
export function legalContactEmail(): string {
  return process.env.SUPPORT_EMAIL?.trim() || "support@joinpn.com";
}
