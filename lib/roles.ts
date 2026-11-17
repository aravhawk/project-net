/**
 * Member roles. `outreach` members have unlimited invitations and nothing else: no moderation, no admin console,
 * no view of anyone's account. Only administrators and moderators are staff (`isStaff` in lib/auth/viewer.ts).
 */
export const ROLES = ["member", "outreach", "moderator", "founder"] as const;
export type Role = (typeof ROLES)[number];

/** Roles an administrator can give or take away from the admin console. Administrators are changed from the command line. */
export const ASSIGNABLE_ROLES = ["member", "outreach", "moderator"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/** Administrators and outreach members invite without any limit: no slot cap. (Nobody has a daily limit; the lifetime cap is the only one.) */
export const hasUnlimitedInvites = (role: string | null | undefined) => role === "founder" || role === "outreach";

export const isStaffRole = (role: string | null | undefined) => role === "moderator" || role === "founder";

/**
 * What a member is told when an administrator changes their role. Says what changed and what it means for them, in the
 * same terms as the pages: a moderator reviews reports, outreach has unlimited invitations, and leaving outreach
 * brings back the ordinary limit while the invitations already sent stay valid.
 */
export function roleChangeMessage(from: string, to: string): string {
  if (to === "moderator") {
    return from === "outreach"
      ? "You are now a moderator and no longer on outreach. You can review reports in Moderation, and your invitation limit is back to the standard one."
      : "You are now a moderator. You can review reports and flagged content in Moderation.";
  }
  if (to === "outreach") {
    return from === "moderator"
      ? "You are no longer a moderator. You are now on outreach, with unlimited invitations."
      : "You are now on outreach. You can send unlimited invitations.";
  }
  return from === "moderator"
    ? "You are no longer a moderator."
    : "You are no longer on outreach. Invitations you already sent stay valid, and your invitation limit is back to the standard one.";
}
