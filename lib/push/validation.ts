import { z } from "zod";

/**
 * The PushSubscription a browser hands to the subscribe action (`subscription.toJSON()`), checked at the trust boundary.
 *
 * The server later POSTs to the endpoint, so it is restricted to https on the push services browsers actually use.
 * Without the allowlist a member could point the server at any https host. Extend it if a browser ships a new service.
 */
export const PUSH_SERVICE_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge on Android, Samsung Internet, Opera, Brave
  "android.googleapis.com", // older Chrome subscriptions
  "push.services.mozilla.com", // Firefox (updates.push.services.mozilla.com)
  "push.apple.com", // Safari on macOS, iPhone and iPad (web.push.apple.com)
  "notify.windows.com", // Edge on Windows (*.notify.windows.com)
];

export function isPushServiceUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** URL-safe base64 of exactly `bytes` bytes (padding tolerated, as some browsers add it). */
const key = (bytes: number, check?: (buf: Buffer) => boolean) =>
  z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_-]+={0,2}$/)
    .refine((value) => {
      const buf = Buffer.from(value.replace(/=+$/, ""), "base64url");
      return buf.length === bytes && (!check || check(buf));
    });

export const pushSubscriptionInput = z.object({
  endpoint: z.string().max(2048).refine(isPushServiceUrl, "Not a push service address."),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    // An uncompressed P-256 point: 0x04, then x and y.
    p256dh: key(65, (buf) => buf[0] === 0x04),
    auth: key(16),
  }),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInput>;

export const pushEndpointInput = z.string().max(2048).refine(isPushServiceUrl);
