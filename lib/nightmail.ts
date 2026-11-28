import "server-only";
import { sendEmail as sendNightmailEmail, type SendEmailData } from "@nightmail/sdk";
import { createClient } from "@nightmail/sdk/client";

type NightmailMessage = Required<Pick<SendEmailData["body"], "from" | "to" | "subject" | "text">> & Pick<SendEmailData["body"], "fromName" | "html">;

/**
 * Sends one message through Nightmail. `from` has no default: every message goes from MAIL_FROM (lib/mail.ts).
 * Reuse the same `idempotencyKey` for the same message so a retry cannot deliver it twice; a 202 means queued, not delivered.
 */
export async function sendEmail({ from, fromName, to, subject, text, html }: NightmailMessage, idempotencyKey: string) {
  const apiKey = process.env.NIGHTMAIL_API_KEY?.trim();
  if (!apiKey) throw new Error("NIGHTMAIL_API_KEY is not set");

  const client = createClient({
    baseUrl: "https://nightmail.dev",
    auth: (scheme) => (scheme.scheme === "bearer" ? apiKey : undefined),
  });
  const result = await sendNightmailEmail({
    client,
    headers: { "Idempotency-Key": idempotencyKey },
    body: { from, fromName, to, subject, text, html, kind: "transactional", tracking: false },
    signal: AbortSignal.timeout(10_000),
  });
  if (!result.data?.id) {
    // Never echo the provider message: it can contain the recipient address. The code and status are safe.
    const code = (result.error as { error?: { code?: unknown } } | undefined)?.error?.code;
    const status = result.response?.status;
    const detail = [status ? `HTTP ${status}` : null, typeof code === "string" ? code : null].filter(Boolean).join(", ");
    throw new Error(detail ? `Nightmail send failed (${detail})` : "Nightmail send failed");
  }
  return result.data;
}
