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

export async function sendDeletionNotice(to: string, deletesOn: Date) {
  const { subject, text, html } = buildDeletionEmail(deletesOn);
  await sendMail({ to, subject, text, html });
}
