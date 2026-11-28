import "server-only";
import { APP_NAME, APP_URL, inviteLinkBase } from "@/lib/env";
import { inviteLinkPrefix } from "@/lib/invites/link";
import { htmlEmail, sendMail } from "@/lib/mail";

/** The link to share for a code: `https://joinpn.com/<code>` when INVITE_LINK_BASE_URL is set, else `<app url>/join/<code>`. */
export function inviteUrl(code: string): string {
  return `${inviteLinkPrefix(inviteLinkBase, APP_URL)}${code}`;
}

/** Plain-text-first invitation email, sent from the system in the inviter's name. */
export function buildInviteEmail(args: { inviterName: string; code: string; expiresAt: Date }) {
  const url = inviteUrl(args.code);
  const expires = args.expiresAt.toLocaleDateString("en", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  const subject = `${args.inviterName} invited you to ${APP_NAME}`;
  const text = [
    `${args.inviterName} has invited you to join ${APP_NAME}, a site where members post projects and research under their real names.`,
    "",
    "To accept, open the link below and sign up with this email address.",
    "",
    url,
    "",
    `Your invitation code is ${args.code}. It works once and expires on ${expires} (UTC).`,
    "",
    "If you were not expecting this, you can ignore the message. Nothing happens unless you open the link.",
  ].join("\n");
  const html = htmlEmail({
    paragraphs: [
      `${args.inviterName} has invited you to join ${APP_NAME}, a site where members post projects and research under their real names.`,
      "To accept, open the link below and sign up with this email address.",
    ],
    action: { label: url, url },
    footer: `Your invitation code is ${args.code}. It works once and expires on ${expires} (UTC). If you were not expecting this, you can ignore the message. Nothing happens unless you open the link.`,
  });
  return { subject, text, html };
}

export async function sendInviteEmail(args: { inviteId: string; to: string; inviterName: string; code: string; expiresAt: Date }) {
  const { subject, text, html } = buildInviteEmail(args);
  await sendMail({ to: args.to, subject, text, html, idempotencyKey: `invite:${args.inviteId}` });
}
