/**
 * VAPID configuration for Web Push. Push is on only when all three variables are set and valid; otherwise the
 * Settings section is hidden and notify() queues nothing. Generate a key pair with `pnpm exec web-push generate-vapid-keys`.
 *
 * Pure (reads only the env object it is given), so lib/startup.ts can report on it. The private key must never reach a
 * client component: pages pass only `publicKey` down.
 */

type Env = Record<string, string | undefined>;

export type PushConfig = { publicKey: string; privateKey: string; subject: string };

const B64URL = /^[A-Za-z0-9_-]+$/;

const decodedLength = (value: string) => (B64URL.test(value) ? Buffer.from(value, "base64url").length : -1);

/** What is wrong with the push variables, or an empty list. `off` when none of them is set. */
export function checkPushEnv(env: Env): { state: "off" | "on" | "invalid"; problems: string[] } {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = env.VAPID_SUBJECT?.trim() ?? "";
  if (!publicKey && !privateKey && !subject) return { state: "off", problems: [] };
  const problems: string[] = [];
  if (!publicKey) problems.push("VAPID_PUBLIC_KEY is not set.");
  else if (decodedLength(publicKey) !== 65) problems.push("VAPID_PUBLIC_KEY is not a URL-safe base64 P-256 public key (65 bytes).");
  if (!privateKey) problems.push("VAPID_PRIVATE_KEY is not set.");
  else if (decodedLength(privateKey) !== 32) problems.push("VAPID_PRIVATE_KEY is not a URL-safe base64 P-256 private key (32 bytes).");
  if (!subject) problems.push("VAPID_SUBJECT is not set (mailto:support@joinpn.com).");
  else if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) problems.push("VAPID_SUBJECT must be a mailto: address or an https:// URL.");
  return { state: problems.length ? "invalid" : "on", problems };
}

/** The configuration, or null when push is off or misconfigured. */
export function pushConfig(env: Env = process.env): PushConfig | null {
  if (checkPushEnv(env).state !== "on") return null;
  return { publicKey: env.VAPID_PUBLIC_KEY!.trim(), privateKey: env.VAPID_PRIVATE_KEY!.trim(), subject: env.VAPID_SUBJECT!.trim() };
}

/** The application server key the browser subscribes with, or null when push is off. Safe to pass to the client. */
export function pushPublicKey(env: Env = process.env): string | null {
  return pushConfig(env)?.publicKey ?? null;
}
