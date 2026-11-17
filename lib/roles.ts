/**
 * Member roles. `outreach` members have unlimited invitations and nothing else: no moderation, no admin console,
 * no view of anyone's account. Only founders and moderators are staff (`isStaff` in lib/auth/viewer.ts).
 */
export const ROLES = ["member", "outreach", "moderator", "founder"] as const;
export type Role = (typeof ROLES)[number];

/** Roles a founder can give or take away from the admin console. Founders are changed from the command line. */
export const ASSIGNABLE_ROLES = ["member", "outreach", "moderator"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/** Founders and outreach members invite without any limit: no slot cap. (Nobody has a daily limit; the lifetime cap is the only one.) */
export const hasUnlimitedInvites = (role: string | null | undefined) => role === "founder" || role === "outreach";

export const isStaffRole = (role: string | null | undefined) => role === "moderator" || role === "founder";
