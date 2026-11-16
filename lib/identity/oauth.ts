import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { pgCode } from "@/lib/db/errors";
import { APP_URL, getSessionSecret, github, orcid } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { VERIFY_ERRORS, isVerifyErrorSlug, isVerifyProvider, reportErrorHref, type VerifyErrorSlug } from "./verify-errors";

/**
 * OAuth helpers for GitHub and ORCID account verification (SPEC §3.1).
 *
 * State protection: the `state` query parameter must equal a value held in a signed, httpOnly, short-lived cookie
 * that also records which member started the flow. The callback rejects anything else, so a code obtained in
 * someone else's browser can never be attached to this member.
 */

export type OAuthProvider = "github" | "orcid";

/** Where a flow may return to. Never taken from a free-form URL. */
const RETURN_PATHS = ["/onboarding", "/settings/identity"] as const;
export type ReturnPath = (typeof RETURN_PATHS)[number];

export function safeReturnPath(input: string | null | undefined): ReturnPath {
  return RETURN_PATHS.find((p) => p === input) ?? "/onboarding";
}

export const OAUTH_COOKIE_MAX_AGE = 10 * 60;
export const oauthCookieName = (provider: OAuthProvider) => `pn_oauth_${provider}`;
export const oauthCookiePath = (provider: OAuthProvider) => `/api/verify/${provider}`;
export const redirectUri = (provider: OAuthProvider) => `${APP_URL}/api/verify/${provider}/callback`;

type StatePayload = { s: string; u: string; n: ReturnPath; t: number };

function mac(payload: string) {
  return createHmac("sha256", getSessionSecret()).update(`oauth:${payload}`).digest("base64url");
}

function equal(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createOAuthState(userId: string, next: ReturnPath): { state: string; cookie: string } {
  const state = randomBytes(24).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ s: state, u: userId, n: next, t: Date.now() } satisfies StatePayload)).toString("base64url");
  return { state, cookie: `${payload}.${mac(payload)}` };
}

/** Returns the return path when the cookie is genuine, fresh, issued to this member, and matches the query state. */
export function verifyOAuthState(args: { cookie: string | undefined; state: string | null; userId: string }): ReturnPath | null {
  const { cookie, state, userId } = args;
  if (!cookie || !state) return null;
  const [payload, signature] = cookie.split(".");
  if (!payload || !signature || !equal(signature, mac(payload))) return null;
  let parsed: StatePayload;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as StatePayload;
  } catch {
    return null;
  }
  if (typeof parsed.s !== "string" || typeof parsed.u !== "string" || typeof parsed.t !== "number") return null;
  if (Date.now() - parsed.t > OAUTH_COOKIE_MAX_AGE * 1000 || parsed.t > Date.now() + 60_000) return null;
  if (!equal(parsed.s, state) || parsed.u !== userId) return null;
  return safeReturnPath(parsed.n);
}

// ---------------------------------------------------------------- authorize URLs
export function githubAuthorizeUrl(state: string): string {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", github.clientId ?? "");
  url.searchParams.set("redirect_uri", redirectUri("github"));
  url.searchParams.set("state", state);
  url.searchParams.set("allow_signup", "false");
  // Always show GitHub's account picker. Without it a member who is signed in to GitHub is sent straight back, with no
  // way to choose another of their accounts (GitHub changelog 2024-06-07). An unknown parameter is ignored, so this is harmless if it is not honored.
  url.searchParams.set("prompt", "select_account");
  // No scope: a scope-less token can only read the public profile, which is all we need.
  return url.toString();
}

export function orcidAuthorizeUrl(state: string): string {
  const url = new URL(`${orcid.baseUrl}/oauth/authorize`);
  url.searchParams.set("client_id", orcid.clientId ?? "");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "/authenticate");
  url.searchParams.set("redirect_uri", redirectUri("orcid"));
  url.searchParams.set("state", state);
  return url.toString();
}

// ---------------------------------------------------------------- token exchange
/**
 * `rejected`: the provider refused the sign-in code. `profile`: it answered with something we cannot use.
 * `reason` is the provider's own error string (for example GitHub's `bad_verification_code`), when it gave one.
 */
export class OAuthError extends Error {
  constructor(
    message: string,
    readonly kind: "rejected" | "profile" = "rejected",
    readonly reason: string | null = null,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

export type ExternalIdentity = {
  externalId: string;
  handle: string;
  profileUrl: string;
  name: string | null;
};

const TIMEOUT_MS = 10_000;

async function json(res: Response): Promise<Record<string, unknown>> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") throw new OAuthError("Provider returned an unreadable response", "profile");
  return body;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export async function fetchGithubIdentity(code: string): Promise<ExternalIdentity> {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: github.clientId,
      client_secret: github.clientSecret,
      code,
      redirect_uri: redirectUri("github"),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const token = await json(tokenRes);
  const accessToken = str(token.access_token);
  if (!tokenRes.ok || !accessToken) {
    const reason = str(token.error);
    throw new OAuthError(`GitHub token exchange failed: ${reason ?? tokenRes.status}`, "rejected", reason);
  }

  const userRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "the-project-network",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const user = await json(userRes);
  const id = typeof user.id === "number" && Number.isSafeInteger(user.id) ? String(user.id) : null;
  const login = str(user.login);
  if (!userRes.ok || !id || !login || !/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new OAuthError("GitHub profile could not be read", "profile");
  return {
    externalId: id,
    handle: login,
    profileUrl: `https://github.com/${login}`,
    name: str(user.name),
  };
}

const ORCID_ID = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/;

export async function fetchOrcidIdentity(code: string): Promise<ExternalIdentity> {
  const res = await fetch(`${orcid.baseUrl}/oauth/token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: orcid.clientId ?? "",
      client_secret: orcid.clientSecret ?? "",
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri("orcid"),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await json(res);
  const id = str(body.orcid);
  if (!res.ok || !id || !ORCID_ID.test(id)) {
    const error = str(body.error);
    // ORCID answers a spent code with invalid_grant and "Reused authorization code: <code>". Keep the words, not the code.
    const said = str(body.error_description)?.split(":")[0].slice(0, 60) ?? null;
    const reused = error === "invalid_grant" && /^reused authorization code/i.test(said ?? "");
    throw new OAuthError(
      `ORCID token exchange failed: ${error ?? res.status}${said ? ` (${said})` : ""}`,
      "rejected",
      reused ? "reused_authorization_code" : error,
    );
  }
  return {
    externalId: id,
    handle: id,
    profileUrl: `${orcid.baseUrl}/${id}`,
    // Absent when the researcher keeps their name private; the name review queue handles that case.
    name: str(body.name),
  };
}

const SPENT_CODE_REASONS = ["bad_verification_code", "reused_authorization_code"];

/**
 * Could this refusal be the same sign-in arriving a second time (its one-time code already spent)? Wider than the
 * `reused` outcome on purpose: it also takes ORCID's bare invalid_grant. The callback only uses it to decide whether the
 * member should be told they are connected, and only when they already have that account connected, so the worst a
 * wrong guess does is say "connected" to someone who is.
 */
export function mayBeRepeatedSignIn(err: unknown): boolean {
  return err instanceof OAuthError && err.kind === "rejected" && (SPENT_CODE_REASONS.includes(err.reason ?? "") || err.reason === "invalid_grant");
}

/**
 * Sort anything the callback can throw into one of the verify error outcomes, plus a short detail for the audit log.
 * The detail is our own text or an error type, never a driver message (those can carry query values).
 */
export function classifyOAuthError(err: unknown): { slug: VerifyErrorSlug; detail: string } {
  if (err instanceof UserError) {
    return err.code === "already_used" ? { slug: "used", detail: err.code } : { slug: "blocked", detail: err.code };
  }
  if (err instanceof OAuthError) {
    // GitHub says bad_verification_code for a code that was already redeemed, has expired, or does not match the request;
    // ORCID says invalid_grant "Reused authorization code". Only those exact answers: a bare invalid_grant can also mean a
    // setup mistake, which members should be able to report, so it stays V110.
    if (err.kind === "rejected" && SPENT_CODE_REASONS.includes(err.reason ?? "")) {
      return { slug: "reused", detail: err.message.slice(0, 160) };
    }
    return { slug: err.kind === "profile" ? "profile" : "rejected", detail: err.message.slice(0, 160) };
  }
  // fetch reports a timeout as a TimeoutError or AbortError and a network failure as a TypeError.
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError" || err instanceof TypeError)) {
    return { slug: "unreachable", detail: err.name };
  }
  const pg = pgCode(err);
  const name = err instanceof Error ? err.name : typeof err;
  return { slug: "failed", detail: pg ? `${name} ${pg}` : name };
}

// ---------------------------------------------------------------- feedback shown after a flow
export type VerifyFeedback = {
  tone: "ok" | "error";
  message: string;
  /** The error code to quote ("V110"), for errors. */
  code?: string;
  /** "Report this error": the bug report form pre-filled from the code and provider. Absent where the member can fix it themselves. */
  report?: { href: string };
};

const PROVIDER_NAME = { github: "GitHub", orcid: "ORCID" } as const;

export function verifyFeedback(params: { verified?: string; verify_error?: string; provider?: string }): VerifyFeedback | null {
  const providerKey = isVerifyProvider(params.provider) ? params.provider : null;
  const provider = providerKey ? PROVIDER_NAME[providerKey] : "that provider";
  if (params.verified === "github" || params.verified === "orcid") {
    return { tone: "ok", message: `${PROVIDER_NAME[params.verified]} is connected.` };
  }
  if (!isVerifyErrorSlug(params.verify_error)) return null;
  const info = VERIFY_ERRORS[params.verify_error];
  return {
    tone: "error",
    message: info.message(provider),
    code: info.code,
    ...(info.report && providerKey ? { report: { href: reportErrorHref(params.verify_error, providerKey) } } : {}),
  };
}
