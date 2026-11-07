/** Calm, plain notification copy for moderation events. Rendered verbatim by the notification inbox (data.message). */
export const modMessage = {
  hidden: (noun: "entry" | "comment") => `Your ${noun} was hidden while moderators review it.`,
  restored: (noun: "entry" | "comment") => `Moderators reviewed your ${noun} and restored it.`,
  upheld: (noun: "entry" | "comment") => `Moderators reviewed your ${noun} and kept it hidden.`,
  imageApproved: "Your image was approved.",
  imageRejected: "Your image can't be used.",
  warning: (reason: string) => `A moderator sent you a warning: ${reason}`,
  suspended: (reason: string) => `Your account was suspended: ${reason}`,
  unsuspended: "Your account was reinstated.",
  nameApproved: "Your name was approved.",
  nameRejected: "Your name could not be approved, and your account is suspended. Contact a moderator to appeal.",
  inviteeRemoved: (name: string) => `${name}, a member you invited, was removed from the network.`,
  inviteePenalty: (name: string) =>
    `${name}, a member you invited, was removed for abuse. One invite slot was taken from your account.`,
} as const;
