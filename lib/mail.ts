import "server-only";
import { randomUUID } from "node:crypto";
import { mailFrom } from "@/lib/env";
import { sendEmail } from "@/lib/nightmail";

export type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Names this message for the provider: a retry with the same key is delivered once. Build it from a record id plus the kind of mail (`invite:<id>`). Omit it only when nothing identifies the message, and a random key is used. */
  idempotencyKey?: string;
};

/**
 * Transactional email. With NIGHTMAIL_API_KEY set this sends through Nightmail; otherwise (local
 * development) the message is printed to the server console so flows can be exercised without a provider.
 * Throws when the provider rejects the message, so callers decide whether a failed send matters.
 */
export async function sendMail({ idempotencyKey, ...message }: MailMessage): Promise<{ id: string | null }> {
  if (!process.env.NIGHTMAIL_API_KEY?.trim()) {
    console.info(
      `[mail] To: ${message.to}\n[mail] Subject: ${message.subject}\n${message.text
        .split("\n")
        .map((line) => `[mail] ${line}`)
        .join("\n")}`,
    );
    return { id: null };
  }

  const sender = mailFrom.trim();
  const namedSender = /^([^<>]*)<([^<>]+)>$/.exec(sender);
  const from = namedSender ? namedSender[2].trim() : sender;
  const fromName = namedSender?.[1].trim().replace(/^"(.*)"$/, "$1") || undefined;
  const { id } = await sendEmail({ ...message, from, fromName }, idempotencyKey ?? randomUUID());
  return { id };
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/**
 * Minimal, calm HTML wrapper for plain-text-first mail: system fonts, one column, no images, no tracking.
 * `paragraphs` are escaped; `action` renders a single link.
 */
export function htmlEmail(opts: { paragraphs: string[]; action?: { label: string; url: string }; footer?: string }): string {
  const p = (s: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#1d2230">${escapeHtml(s)}</p>`;
  const action = opts.action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(opts.action.url)}" style="color:#2540b8;font-size:16px">${escapeHtml(opts.action.label)}</a></p>`
    : "";
  const footer = opts.footer
    ? `<p style="margin:32px 0 0;padding-top:16px;border-top:1px solid #dcdad2;font-size:13px;line-height:1.5;color:#5b6070">${escapeHtml(opts.footer)}</p>`
    : "";
  return `<!doctype html><html lang="en"><body style="margin:0;padding:32px 20px;background:#f6f5f1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"><div style="max-width:520px;margin:0 auto">${opts.paragraphs.map(p).join("")}${action}${footer}</div></body></html>`;
}
