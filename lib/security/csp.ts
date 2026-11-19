import { createHash, randomBytes } from "node:crypto";
import { THEME_SCRIPT } from "./theme-script";

/**
 * Content Security Policy (SPEC §11), built per request in proxy.ts.
 *
 * Scripts: nonce + 'strict-dynamic'. Next.js reads the nonce from the request's Content-Security-Policy header and
 * stamps it on its own scripts, and ClerkProvider/next-themes get it explicitly (components/providers.tsx). Scripts
 * those trusted scripts load (Clerk's UI chunks, Turnstile) are allowed by strict-dynamic; the host sources below are
 * only the fallback for browsers without strict-dynamic. Nonces need dynamic rendering: the root layout reads
 * request headers, so no page is prerendered without one.
 *
 * Styles: 'unsafe-inline' is kept on purpose. (1) Clerk's prebuilt components inject <style> elements at runtime, and
 * (2) shiki code blocks, KaTeX math and motion all emit `style="..."` attributes, which a nonce cannot cover. Inline
 * CSS cannot execute script, and anything that could abuse it (injected HTML) is already blocked by the sanitizer
 * and by script-src, so the risk it adds is small next to rewriting those libraries.
 */

/** Clerk's Frontend API host, encoded in the publishable key (`pk_test_<base64 of host + "$">`). Null if unreadable. */
export function clerkFrontendApi(publishableKey: string | undefined | null): string | null {
  const match = /^pk_(?:test|live)_(.+)$/.exec(publishableKey?.trim() ?? "");
  if (!match) return null;
  try {
    const host = Buffer.from(match[1], "base64").toString("utf8").replace(/\$$/, "");
    // The host ends up inside a header: accept only a plain DNS name.
    return /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(host) ? host.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function generateNonce(): string {
  return randomBytes(16).toString("base64");
}

const sha256 = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

export type CspOptions = {
  nonce: string;
  /** `next dev`: React needs eval for server stack reconstruction, and HMR uses websockets. */
  dev?: boolean;
  /** Publishable key; its Frontend API origin is allowed when present. Omit when Clerk is not configured. */
  clerkPublishableKey?: string | null;
  /** Origin of the Cloudflare-proxied media host (MEDIA_BASE_URL), allowed for images when configured. */
  mediaOrigin?: string | null;
  /** Origins of members' running and deployed apps (lib/agents/env.ts), framed on the run page and used for screenshots. */
  previewOrigins?: readonly string[];
};

/** The full header value. Everything is spelled out, there is no `default-src` fallthrough surprise. */
export function buildCsp({ nonce, dev = false, clerkPublishableKey, mediaOrigin, previewOrigins = [] }: CspOptions): string {
  const fapi = clerkFrontendApi(clerkPublishableKey);
  const clerk = fapi ? [`https://${fapi}`] : [];
  const clerkOn = Boolean(clerkPublishableKey);

  // Cloudflare Turnstile (Clerk bot protection) is a script plus an iframe. Clerk Protect lives on protect.clerk.com.
  const turnstile = clerkOn ? ["https://challenges.cloudflare.com"] : [];
  const protect = clerkOn ? ["https://*.protect.clerk.com"] : [];

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      sha256(THEME_SCRIPT), // app/global-error.tsx cannot read the nonce
      ...clerk,
      ...turnstile,
      ...protect,
      ...(dev ? ["'unsafe-eval'"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    // Entry images are our own /media route (which redirects approved ones to the media host when one is configured);
    // Clerk serves profile images from img.clerk.com.
    "img-src": ["'self'", "data:", "blob:", ...(mediaOrigin ? [mediaOrigin] : []), ...previewOrigins, ...(clerkOn ? ["https://img.clerk.com"] : [])],
    // next/font and KaTeX fonts are bundled and served from /_next/static.
    "font-src": ["'self'"],
    "connect-src": [
      "'self'",
      ...clerk,
      ...(clerkOn ? ["https://clerk-telemetry.com", "https://*.clerk-telemetry.com", "https://img.clerk.com"] : []),
      ...protect,
      ...(dev ? ["ws:", "wss:"] : []),
    ],
    "frame-src": ["'self'", ...turnstile, ...protect, ...previewOrigins],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "media-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    // Sign-in with GitHub, ORCID and Google are plain navigations (links and redirects), never form posts.
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };

  const parts = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (!dev) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}
