import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { buildCsp, generateNonce } from "@/lib/security/csp";

const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
const clerkOn = Boolean(publishableKey && process.env.CLERK_SECRET_KEY);
const dev = process.env.NODE_ENV === "development";

/**
 * Paths that never carry a session and must not be touched by auth middleware:
 *  - /api/webhooks/*: authenticated by a Svix signature over the raw body (verifyWebhook), not by cookies.
 *  - /api/cron/*: authenticated by the CRON_SECRET bearer token.
 */
const BYPASS = ["/api/webhooks/", "/api/cron/"];
/** JSON, images and other non-document responses: no CSP needed, and /media sets its own tighter policy. */
const NON_DOCUMENT = ["/api/", "/media/"];

/**
 * Next.js nonce plumbing (node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md): a fresh nonce per
 * request goes on the REQUEST headers (Next reads it from there while rendering and stamps framework scripts, and
 * app code reads `x-nonce`), and the policy goes on the response for the browser to enforce.
 */
function withCsp(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  if (NON_DOCUMENT.some((p) => pathname.startsWith(p))) return NextResponse.next();

  const nonce = generateNonce();
  const csp = buildCsp({ nonce, dev, clerkPublishableKey: clerkOn ? publishableKey : null });
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

const clerk = clerkMiddleware((_auth, req) => withCsp(req));

/** Optimistic layer only: attaches Clerk auth state. Authorization happens in lib/auth/viewer.ts and services. */
export default function proxy(req: NextRequest, ev: NextFetchEvent) {
  if (BYPASS.some((p) => req.nextUrl.pathname.startsWith(p))) return NextResponse.next();
  if (clerkOn) return clerk(req, ev);
  return withCsp(req);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
