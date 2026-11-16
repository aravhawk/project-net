import { isVerifyErrorSlug, isVerifyProvider, type VerifyErrorSlug, type VerifyProvider } from "./verify-errors";

/**
 * How a GitHub or ORCID sign-in tells the page it returns to what happened ("ORCID is connected", or an error code).
 *
 * Not through the address: the callback sets this short-lived cookie and redirects to the plain page, which reads it,
 * shows the box, and clears it. So the address never carries a note, and a reload shows the page without the box.
 * The value only says which provider and which outcome, nothing secret, and is checked against the known lists on read,
 * so a hand-made cookie can show nothing but our own messages. No server imports: the browser clears it too.
 */
export const VERIFY_FLASH_COOKIE = "pn_verify_flash";
/** Long enough to cross one redirect. If the browser never clears it, it is gone before anyone returns to the page. */
export const VERIFY_FLASH_MAX_AGE = 30;

export type VerifyFlash = { verified: VerifyProvider } | { error: VerifyErrorSlug; provider?: VerifyProvider };

/** `ok.orcid` or `err.rejected.orcid` (`err.state.-` when the provider is not known). */
export function encodeVerifyFlash(flash: VerifyFlash): string {
  return "verified" in flash ? `ok.${flash.verified}` : `err.${flash.error}.${flash.provider ?? "-"}`;
}

/** The parameters `verifyFeedback` takes, or none when the cookie is absent or not one of ours. */
export function decodeVerifyFlash(value: string | undefined): { verified?: string; verify_error?: string; provider?: string } {
  const [kind, a, b] = (value ?? "").split(".");
  if (kind === "ok" && isVerifyProvider(a)) return { verified: a };
  if (kind === "err" && isVerifyErrorSlug(a)) return { verify_error: a, ...(isVerifyProvider(b) ? { provider: b } : {}) };
  return {};
}
