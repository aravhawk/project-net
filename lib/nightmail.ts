import "server-only";
import { sendEmail as sendNightmailEmail, type SendEmailData } from "@nightmail/sdk";
import { createClient } from "@nightmail/sdk/client";

const defaultFrom = "hello@heram-nagabhairus-hf.nightmail.email";

type NightmailMessage = Required<Pick<SendEmailData["body"], "to" | "subject" | "text">> &
  Pick<SendEmailData["body"], "fromName" | "html"> & { from?: string };

export async function sendEmail({ from = defaultFrom, fromName, to, subject, text, html }: NightmailMessage, idempotencyKey: string) {
  const apiKey = process.env.NIGHTMAIL_API_KEY?.trim();
  if (!apiKey) throw new Error("NIGHTMAIL_API_KEY is not set");

  const client = createClient({
    baseUrl: "https://nightmail.dev",
    auth: (scheme) => (scheme.scheme === "bearer" ? apiKey : undefined),
  });
  const result = await sendNightmailEmail({
    client,
    headers: { "Idempotency-Key": idempotencyKey },
    body: { from, fromName, to, subject, text, html, kind: "transactional" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!result.data) {
    const status = result.response?.status;
    throw new Error(status ? `Nightmail send failed (HTTP ${status})` : "Nightmail send failed");
  }
  return result.data;
}
