import "server-only";
import type { PushConfig } from "./config";

/** Where a message goes: one row of push_subscriptions. */
export type PushTarget = { endpoint: string; p256dh: string; auth: string };

/** An already serialized payload plus the delivery headers. */
export type PushMessage = { payload: string; topic: string; ttl: number };

/**
 * Sends one encrypted message and resolves to the push service's HTTP status. Throws only when there was no answer
 * (network error, timeout). Tests pass a stub; production uses `webPushSender`.
 */
export type PushSender = (target: PushTarget, message: PushMessage) => Promise<number>;

/** What a status means for the subscription and the queued notification. */
export type PushOutcome = "sent" | "gone" | "retry" | "rejected";

export function classifyPushStatus(status: number): PushOutcome {
  if (status >= 200 && status < 300) return "sent";
  // The subscription expired or the member revoked it in the browser: it will never work again.
  if (status === 404 || status === 410) return "gone";
  if (status === 429 || status >= 500) return "retry";
  // 400, 401, 403, 413: our request is wrong (a key mismatch or a misconfiguration). Retrying will not help, and deleting
  // the subscription would wipe every device if the VAPID keys were misconfigured, so the row is kept.
  return "rejected";
}

/** How long the push service keeps a message for an offline device. The notification stays in the app regardless. */
export const PUSH_TTL_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 5_000;

/**
 * The real sender, through the `web-push` package (aes128gcm payload encryption and the VAPID JWT). Loaded on first
 * use so it never weighs on requests that send nothing.
 */
export function webPushSender(config: PushConfig): PushSender {
  return async (target, message) => {
    const { sendNotification, WebPushError } = await import("web-push");
    try {
      const res = await sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, message.payload, {
        vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
        TTL: message.ttl,
        urgency: "normal",
        topic: message.topic,
        contentEncoding: "aes128gcm",
        timeout: TIMEOUT_MS,
      });
      return res.statusCode;
    } catch (err) {
      if (err instanceof WebPushError) return err.statusCode;
      throw err;
    }
  };
}
