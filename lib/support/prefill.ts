import { VERIFY_ERRORS, isVerifyProvider, slugForCode } from "@/lib/identity/verify-errors";

/**
 * What the bug report form starts with when it is opened from an error ("Report this error"). Built only from a known
 * error code and a known provider, never from free text in the URL, so a crafted link cannot put words in a member's
 * mouth. Returns null for anything else (the form then opens blank). The member can edit all of it before sending.
 */
export function bugReportDefaults(params: { error?: string | null; provider?: string | null }): { summary: string; details: string; where: string } | null {
  const slug = slugForCode(params.error);
  if (!slug || !isVerifyProvider(params.provider)) return null;
  const code = VERIFY_ERRORS[slug].code;
  const provider = params.provider === "github" ? "GitHub" : "ORCID";
  return {
    summary: `${provider} connection failed (${code})`,
    details: `I tried to connect ${provider} from Settings and Identity and saw error ${code}.\n\nWhat I did just before: `,
    where: `Settings and Identity, error ${code}`,
  };
}
