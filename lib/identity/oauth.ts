import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { APP_URL, getSessionSecret, github, orcid } from "@/lib/env";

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
export class OAuthError extends Error {}

export type ExternalIdentity = {
  externalId: string;
  handle: string;
  profileUrl: string;
  name: string | null;
};

const TIMEOUT_MS = 10_000;

async function json(res: Response): Promise<Record<string, unknown>> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") throw new OAuthError("Provider returned an unreadable response");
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
  if (!tokenRes.ok || !accessToken) throw new OAuthError(`GitHub token exchange failed: ${str(token.error) ?? tokenRes.status}`);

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
  if (!userRes.ok || !id || !login || !/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new OAuthError("GitHub profile could not be read");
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
  if (!res.ok || !id || !ORCID_ID.test(id)) throw new OAuthError(`ORCID token exchange failed: ${str(body.error) ?? res.status}`);
  return {
    externalId: id,
    handle: id,
    profileUrl: `${orcid.baseUrl}/${id}`,
    // Absent when the researcher keeps their name private; the name review queue handles that case.
    name: str(body.name),
  };
}

// ---------------------------------------------------------------- feedback shown after a flow
export type VerifyFeedback = { tone: "ok" | "error"; message: string };

const PROVIDER_NAME = { github: "GitHub", orcid: "ORCID" } as const;

export function verifyFeedback(params: { verified?: string; verify_error?: string; provider?: string }): VerifyFeedback | null {
  const provider = params.provider === "github" || params.provider === "orcid" ? PROVIDER_NAME[params.provider] : "that provider";
  if (params.verified === "github" || params.verified === "orcid") {
    return { tone: "ok", message: `${PROVIDER_NAME[params.verified]} is connected.` };
  }
  switch (params.verify_error) {
    case "denied":
      return { tone: "error", message: `You declined access on ${provider}. Nothing was connected.` };
    case "used":
      return { tone: "error", message: `That ${provider} account is already linked to another member. If it is yours, sign in to that member, disconnect it under Settings and Identity, then connect it here.` };
    case "state":
      return { tone: "error", message: "That sign-in link expired. Start again from the button below." };
    case "failed":
      return { tone: "error", message: `We couldn’t complete the connection with ${provider}. Try again in a moment.` };
    default:
      return null;
  }
}
