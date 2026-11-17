/**
 * Plain-language labels for moderation concepts. Client-safe (no server imports), shared by the flag dialog
 * and the staff console so a member and a moderator read the same words.
 */

export const FLAG_REASON_OPTIONS = [
  { value: "spam", label: "Spam", description: "Ads, repeated posts, or links with no real work behind them." },
  { value: "abuse", label: "Abuse or harassment", description: "Attacks, threats, or targeting a person." },
  { value: "off_topic", label: "Off topic", description: "Not about a project or research." },
  { value: "unsafe", label: "Unsafe or illegal", description: "Dangerous, explicit, or unlawful material." },
  { value: "impersonation", label: "Impersonation", description: "Pretends to be another person or organization." },
  { value: "other", label: "Something else", description: "Anything a moderator should look at." },
] as const;

/** Reasons that make sense for a member rather than a piece of content. */
export const USER_REPORT_REASON_OPTIONS = [
  { value: "impersonation", label: "Impersonation", description: "Pretends to be another person or organization." },
  { value: "abuse", label: "Abuse or harassment", description: "Attacks, threats, or targeting a person." },
  { value: "spam", label: "Spam", description: "Ads, repeated posts, or accounts that exist to promote something." },
  { value: "unsafe", label: "Unsafe or illegal", description: "Dangerous, explicit, or unlawful behavior." },
  { value: "other", label: "Something else", description: "Anything a moderator should look at." },
] as const;

export type FlagReasonValue = (typeof FLAG_REASON_OPTIONS)[number]["value"];

export const FLAG_REASON_LABEL: Record<string, string> = Object.fromEntries(FLAG_REASON_OPTIONS.map((o) => [o.value, o.label]));

export const NAME_REVIEW_REASON_LABEL: Record<string, string> = {
  provider_mismatch: "Name differs from the verified provider",
  no_provider_name: "Provider shows no name",
  screening: "Flagged by name screening",
  name_change: "Member changed their name",
};

export const PROVIDER_LABEL: Record<string, string> = { github: "GitHub", orcid: "ORCID iD", domain: "Domain" };

export const STATUS_LABEL: Record<string, string> = {
  pending_verification: "Pending verification",
  active: "Active",
  suspended: "Suspended",
  banned: "Banned",
  deleted: "Former member",
};

export const ROLE_LABEL: Record<string, string> = { member: "Member", outreach: "Outreach", moderator: "Moderator", founder: "Administrator" };

export const UPLOAD_PURPOSE_LABEL: Record<string, string> = { avatar: "Avatar", cover: "Cover image", inline: "Image in a post" };

/** Audit action names, in words. Unknown actions fall back to the raw name. */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  "flag.create": "Flag raised",
  "flag.auto_hide": "Auto-hidden by flags",
  "flag.uphold": "Flags upheld",
  "flag.dismiss": "Flags dismissed",
  "entry.hide": "Entry hidden",
  "entry.restore": "Entry restored",
  "comment.hide": "Comment hidden",
  "comment.restore": "Comment restored",
  "upload.approve": "Image approved",
  "upload.reject": "Image rejected",
  "upload.hold": "Image held",
  "upload.revoke": "Image approval withdrawn",
  "upload.reject.critical": "Image rejected (critical)",
  "user.warn": "Member warned",
  "user.suspend": "Member suspended",
  "user.unsuspend": "Member reinstated",
  "user.ban": "Member banned",
  "user.unban": "Ban lifted",
  "user.name_change": "Name changed",
  "appeal.submit": "Appeal sent",
  "appeal.approve": "Appeal approved",
  "appeal.reject": "Appeal rejected",
  "upload.hash_match": "Image blocked by hash match",
  "user.role": "Role changed",
  "name.approve": "Name approved",
  "name.reject": "Name rejected",
  "slots.grant": "Invite slots changed",
  "space.create": "Space created",
  "space.update": "Space edited",
  "space.archive": "Space archived",
  "space.unarchive": "Space restored",
  "invite.issue": "Invite issued",
  "invite.revoke": "Invite revoked",
  "entry.delete": "Entry deleted",
  "entry.delete_staff": "Entry deleted by staff",
  "entry.screen_review": "Entry sent for review",
  "comment.delete_staff": "Comment deleted by staff",
  "comment.screen_review": "Comment sent for review",
  "user.register": "Member registered",
  "user.activate": "Account activated",
  "user.onboarded": "Onboarding finished",
  "user.handle_change": "Handle changed",
  "user.email_sync": "Email address updated",
  "user.email_sync_conflict": "Email address conflict",
  "verification.add": "Verification added",
  "verification.remove": "Verified account disconnected",
  "verification.fail": "Verification failed",
  "account.export": "Data exported",
  "account.deletion_requested": "Account deletion requested",
  "account.deletion_cancelled": "Account deletion cancelled",
  "account.deletion_blocked": "Account deletion blocked",
  "account.purged": "Account removed",
  "account.delete": "Account deleted by an administrator",
  "clerk.user_rejected": "Sign-up rejected",
  "founder.create": "Administrator created",
  "founder.update": "Administrator updated",
  "bug.report": "Bug reported",
};

export function auditActionLabel(action: string) {
  return AUDIT_ACTION_LABEL[action] ?? action;
}
