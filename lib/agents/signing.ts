/**
 * Signed tokens and request signatures shared by the app, the LLM proxy Worker and the member-apps Worker. Web Crypto
 * only and no imports, so Cloudflare Workers can bundle this file directly (the Workers under cloudflare/ import it by relative path).
 *
 * A token is `v1.<scope>.<subject>.<expiresAtSeconds>.<hmac>`: "run" tokens let a sandbox talk to the proxy for one run,
 * "deploy" tokens let it upload one app, "source" tokens only read one app's saved source, and "artifact" tokens only
 * read and write one Launch Kit run's files. The key is AGENT_PROXY_SECRET. Subjects are ids and slugs, which never
 * contain a dot.
 */

export type TokenScope = "run" | "deploy" | "source" | "artifact";

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two hex strings of the same expected length. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signToken(secret: string, scope: TokenScope, subject: string, ttlSeconds: number, nowMs = Date.now()): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const body = `v1.${scope}.${subject}.${exp}`;
  return `${body}.${await hmacHex(secret, body)}`;
}

/** Returns the subject when the token is genuine, unexpired and of the given scope, otherwise null. */
export async function verifyToken(secret: string, token: string, scope: TokenScope, nowMs = Date.now()): Promise<string | null> {
  const parts = token.split(".");
  if (parts.length !== 5 || parts[0] !== "v1" || parts[1] !== scope) return null;
  const [, , subject, exp, sig] = parts;
  if (!subject || !/^\d+$/.test(exp) || Number(exp) * 1000 < nowMs) return null;
  const expected = await hmacHex(secret, `v1.${scope}.${subject}.${exp}`);
  return safeEqual(expected, sig) ? subject : null;
}

export const SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000;

/** Headers for a server to server call: `x-pn-timestamp` (ms) and `x-pn-signature` (hex HMAC of "<timestamp>.<body>"). */
export async function signBody(secret: string, body: string, nowMs = Date.now()): Promise<{ "x-pn-timestamp": string; "x-pn-signature": string }> {
  const ts = String(nowMs);
  return { "x-pn-timestamp": ts, "x-pn-signature": await hmacHex(secret, `${ts}.${body}`) };
}

export async function verifyBody(
  secret: string,
  body: string,
  headers: { timestamp: string | null; signature: string | null },
  nowMs = Date.now(),
): Promise<boolean> {
  const { timestamp, signature } = headers;
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowMs - Number(timestamp)) > SIGNATURE_MAX_SKEW_MS) return false;
  return safeEqual(await hmacHex(secret, `${timestamp}.${body}`), signature);
}
