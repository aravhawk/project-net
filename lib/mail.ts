import "server-only";
import { mailFrom, resendApiKey } from "@/lib/env";

export type MailMessage = { to: string; subject: string; text: string; html: string };

/**
 * Transactional email. With RESEND_API_KEY set this posts to the Resend REST API; otherwise (local
 * development) the message is printed to the server console so flows can be exercised without a provider.
 * Throws when the provider rejects the message, so callers decide whether a failed send matters.
 */
export async function sendMail(message: MailMessage): Promise<{ id: string | null }> {
  if (!resendApiKey) {
    console.info(
      `[mail] To: ${message.to}\n[mail] Subject: ${message.subject}\n${message.text
        .split("\n")
        .map((line) => `[mail] ${line}`)
        .join("\n")}`,
    );
    return { id: null };
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: mailFrom,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    // Do not echo the provider body: it can contain the recipient address.
    throw new Error(`Mail provider rejected the message (HTTP ${res.status})`);
  }
  const body = (await res.json().catch(() => null)) as { id?: string } | null;
  return { id: body?.id ?? null };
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
