import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { github, orcid } from "@/lib/env";
import {
  classifyOAuthError,
  createOAuthState,
  fetchGithubIdentity,
  fetchOrcidIdentity,
  githubAuthorizeUrl,
  mayBeRepeatedSignIn,
  OAUTH_COOKIE_MAX_AGE,
  oauthCookieName,
  oauthCookiePath,
  orcidAuthorizeUrl,
  safeReturnPath,
  type ReturnPath,
  verifyOAuthState,
  type OAuthProvider,
} from "./oauth";
import { listVerifications, recordVerification, recordVerifyFailure } from "./verify";
import { VERIFY_ERRORS, type VerifyErrorSlug } from "./verify-errors";
import { encodeVerifyFlash, VERIFY_FLASH_COOKIE, VERIFY_FLASH_MAX_AGE, type VerifyFlash } from "./verify-flash";

/** Shared implementation behind /api/verify/<provider>/start and /callback. */

const enabled = (p: OAuthProvider) => (p === "github" ? github.enabled : orcid.enabled);
const to = (req: NextRequest, path: string) => NextResponse.redirect(new URL(path, req.url));

/**
 * Back to the page the member started from, at its plain address, with what happened in a short-lived cookie for that
 * page to show once (lib/identity/verify-flash.ts). Never a query parameter: that would stay in the address and show the
 * message again on every reload. The sign-in cookie is cleared with it.
 */
function back(req: NextRequest, path: ReturnPath, provider: OAuthProvider, flash: VerifyFlash) {
  const res = clearCookie(to(req, path), provider);
  res.cookies.set(VERIFY_FLASH_COOKIE, encodeVerifyFlash(flash), {
    httpOnly: false, // the page clears it once it has shown the message
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path,
    maxAge: VERIFY_FLASH_MAX_AGE,
  });
  res.headers.set("Cache-Control", "no-store");
  return res;
}

function clearCookie(res: NextResponse, provider: OAuthProvider) {
  res.cookies.set(oauthCookieName(provider), "", { path: oauthCookiePath(provider), maxAge: 0 });
  return res;
}

/** Record a failure for administrators, whatever happens: a problem recording it must not change what the member sees. */
async function note(userId: string, provider: OAuthProvider, slug: VerifyErrorSlug, detail?: string) {
  try {
    await recordVerifyFailure(await getDb(), userId, provider, slug, detail);
  } catch {
    /* best effort */
  }
}

async function alreadyConnected(userId: string, provider: OAuthProvider): Promise<boolean> {
  try {
    return (await listVerifications(await getDb(), userId)).some((v) => v.provider === provider);
  } catch {
    return false;
  }
}

export async function oauthStart(provider: OAuthProvider, req: NextRequest) {
  const next = safeReturnPath(req.nextUrl.searchParams.get("next"));
  const viewer = await getViewer();
  if (!viewer) return to(req, "/sign-in");
  if (viewer.status === "suspended" || viewer.status === "banned") return to(req, "/suspended");
  if (!enabled(provider)) {
    await note(viewer.id, provider, "unavailable");
    return back(req, next, provider, { error: "unavailable", provider });
  }

  const { state, cookie } = createOAuthState(viewer.id, next);
  const url = provider === "github" ? githubAuthorizeUrl(state) : orcidAuthorizeUrl(state);
  const res = NextResponse.redirect(url);
  res.headers.set("Cache-Control", "no-store");
  res.cookies.set(oauthCookieName(provider), cookie, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: oauthCookiePath(provider),
    maxAge: OAUTH_COOKIE_MAX_AGE,
  });
  return res;
}

export async function oauthCallback(provider: OAuthProvider, req: NextRequest) {
  const viewer = await getViewer();
  if (!viewer) return clearCookie(to(req, "/sign-in"), provider);

  const params = req.nextUrl.searchParams;
  const next = verifyOAuthState({
    cookie: req.cookies.get(oauthCookieName(provider))?.value,
    state: params.get("state"),
    userId: viewer.id,
  });
  const fail = async (slug: VerifyErrorSlug, detail?: string) => {
    await note(viewer.id, provider, slug, detail);
    return back(req, next ?? "/onboarding", provider, { error: slug, provider });
  };

  if (!next) return fail("state");
  if (params.get("error")) return fail("denied");
  if (!enabled(provider)) return fail("unavailable");
  const code = params.get("code");
  if (!code || code.length > 512) return fail("rejected", "the provider returned no usable code");

  try {
    const identity = provider === "github" ? await fetchGithubIdentity(code) : await fetchOrcidIdentity(code);
    await recordVerification(await getDb(), {
      userId: viewer.id,
      provider,
      externalId: identity.externalId,
      handle: identity.handle,
      profileUrl: identity.profileUrl,
      providerName: identity.name,
    });
  } catch (err) {
    const { slug, detail } = classifyOAuthError(err);
    if (mayBeRepeatedSignIn(err) && (await alreadyConnected(viewer.id, provider))) {
      // The one-time code was spent a moment ago, most likely by the same sign-in arriving twice, and it did connect
      // this member. They have what they asked for, so show that instead of an error. The state cookie is signed,
      // tied to this member and cleared by the first response, so a replay from elsewhere never reaches this point.
      return back(req, next, provider, { verified: provider });
    }
    if (slug !== "used") {
      // The code and detail are what the audit log shows; the full error is kept here only for the cases we did not expect.
      console.error(`verify:${provider} callback failed [${VERIFY_ERRORS[slug].code}] ${detail}`, slug === "failed" ? err : "");
    }
    return fail(slug, detail);
  }
  return back(req, next, provider, { verified: provider });
}
