import "server-only";
import { APP_NAME, APP_URL } from "@/lib/env";
import { htmlEmail, sendMail } from "@/lib/mail";

/** Confirmation sent when a member asks to delete their account. Plain, factual, tells them how to cancel. */
export function buildDeletionEmail(deletesOn: Date) {
  const date = deletesOn.toLocaleDateString("en", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  const subject = `Your ${APP_NAME} account is scheduled for deletion`;
  const lines = [
    `You asked to delete your ${APP_NAME} account. It will be permanently deleted on ${date} (UTC).`,
    "Until then nothing is removed. To keep your account, sign in before that date and choose Cancel deletion.",
    "If you did not ask for this, sign in now and cancel it, then review the sign-in methods on your account.",
  ];
  const url = `${APP_URL}/sign-in`;
  return {
    subject,
    text: [...lines.flatMap((l) => [l, ""]), url].join("\n"),
    html: htmlEmail({ paragraphs: lines, action: { label: url, url } }),
  };
}

/** One notice per deletion request: asking again after cancelling gets a new deletion date, so a new key. */
export async function sendDeletionNotice(args: { userId: string; to: string; deletesOn: Date }) {
  const { subject, text, html } = buildDeletionEmail(args.deletesOn);
  await sendMail({ to: args.to, subject, text, html, idempotencyKey: `account-deletion:${args.userId}:${args.deletesOn.getTime()}` });
}
