import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { buildCsp, generateNonce } from "@/lib/security/csp";
import { agentPreviewOrigins } from "@/lib/agents/env";
import { getMediaBase, isMediaHost } from "@/lib/media-config";
import { SHORT_CODE_PATH } from "@/lib/invites/link";

const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
const dev = process.env.NODE_ENV === "development";

/**
 * Paths that never carry a session and must not be touched by auth middleware:
 *  - /api/webhooks/*: authenticated by a Svix signature over the raw body (verifyWebhook), not by cookies.
 *  - /api/cron/*: authenticated by the CRON_SECRET bearer token.
 *  - /api/agents/internal/*: called by the LLM proxy Worker, authenticated by an HMAC over the body (lib/agents/signing.ts).
 */
const BYPASS = ["/api/webhooks/", "/api/cron/", "/api/agents/internal/"];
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
  const csp = buildCsp({ nonce, dev, clerkPublishableKey: publishableKey || null, mediaOrigin: getMediaBase()?.origin, previewOrigins: agentPreviewOrigins() });
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

/**
 * With CLERK_JWT_KEY (the PEM public key from Clerk's API keys page) Clerk checks session tokens locally. Without it,
 * Clerk fetches its signing keys from the Clerk API and keeps them only five minutes per edge instance, so on a quiet
 * site many signed-in requests wait for that fetch first.
 */
const jwtKey = process.env.CLERK_JWT_KEY || undefined;
const clerk = clerkMiddleware((_auth, req) => withCsp(req), jwtKey ? { jwtKey } : undefined);

const isMediaPath = (pathname: string) => pathname === "/m" || pathname.startsWith("/m/");
const notFound = () => new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

/**
 * Optimistic layer only: attaches Clerk auth state. Authorization happens in lib/auth/viewer.ts and services.
 *
 * Media host (MEDIA_BASE_URL, behind Cloudflare): it may only reach /m/* (signed image URLs), and it skips Clerk and
 * the CSP entirely: no session, no cookies, nothing but an image. /m/* on any other host does not exist. (The
 * matcher below already skips paths ending in .webp, so the image URLs themselves never get here; the route
 * handler repeats the host check, this covers every other path on the media host.)
 */
export default function proxy(req: NextRequest, ev: NextFetchEvent) {
  const media = getMediaBase();
  if (media) {
    const { pathname } = req.nextUrl;
    if (isMediaHost(req.headers.get("host"), media)) return isMediaPath(pathname) ? NextResponse.next() : notFound();
    if (isMediaPath(pathname)) return notFound();
  }
  // Short invitation links: joinpn.com/PN-7K2M-QX9D reaches the app as /PN-7K2M-QX9D (Cloudflare keeps the path),
  // and the join page lives at /join/<code>. No session needed, so this answers before Clerk (lib/invites/link.ts).
  const short = SHORT_CODE_PATH.exec(req.nextUrl.pathname);
  if (short) return NextResponse.redirect(new URL(`/join/${short[1].toUpperCase()}`, req.url));
  if (BYPASS.some((p) => req.nextUrl.pathname.startsWith(p))) return NextResponse.next();
  // When Clerk is configured, always run its middleware. Clerk reports a
  // missing secret instead of silently skipping authentication.
  if (publishableKey) return clerk(req, ev);
  return withCsp(req);
}

export const config = {
  matcher: [
    // Skips build output, static files and the generated favicon, Apple icon, social card and robots.txt, which need
    // no session and no CSP (they are images and text, not documents).
    "/((?!_next|(?:icon|apple-icon|opengraph-image|robots\\.txt)$|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
