import { describe, expect, it, vi } from "vitest";
import { UserError } from "@/lib/errors";
import {
  OAuthError,
  classifyOAuthError,
  mayBeRepeatedSignIn,
  createOAuthState,
  githubAuthorizeUrl,
  orcidAuthorizeUrl,
  safeReturnPath,
  verifyFeedback,
  verifyOAuthState,
} from "./oauth";
import { VERIFY_ERRORS, type VerifyErrorSlug } from "./verify-errors";

describe("safeReturnPath", () => {
  it("allows only the fixed return paths", () => {
    expect(safeReturnPath("/settings/identity")).toBe("/settings/identity");
    expect(safeReturnPath("/onboarding")).toBe("/onboarding");
    for (const bad of ["https://evil.example", "//evil.example", "/home", "/settings/identity/../..", "", null, undefined]) {
      expect(safeReturnPath(bad as string | null | undefined)).toBe("/onboarding");
    }
  });
});

describe("OAuth state", () => {
  it("accepts the cookie it issued, for the same member", () => {
    const { state, cookie } = createOAuthState("user-1", "/settings/identity");
    expect(verifyOAuthState({ cookie, state, userId: "user-1" })).toBe("/settings/identity");
  });

  it("rejects a different member, a different state, and a missing cookie or state", () => {
    const { state, cookie } = createOAuthState("user-1", "/onboarding");
    expect(verifyOAuthState({ cookie, state, userId: "user-2" })).toBeNull();
    expect(verifyOAuthState({ cookie, state: `${state}x`, userId: "user-1" })).toBeNull();
    expect(verifyOAuthState({ cookie: undefined, state, userId: "user-1" })).toBeNull();
    expect(verifyOAuthState({ cookie, state: null, userId: "user-1" })).toBeNull();
  });

  it("rejects a tampered payload", () => {
    const { state, cookie } = createOAuthState("user-1", "/onboarding");
    const [payload, mac] = cookie.split(".");
    const forged = Buffer.from(JSON.stringify({ s: state, u: "user-2", n: "/onboarding", t: Date.now() })).toString("base64url");
    expect(verifyOAuthState({ cookie: `${forged}.${mac}`, state, userId: "user-2" })).toBeNull();
    expect(verifyOAuthState({ cookie: `${payload}.AAAA`, state, userId: "user-1" })).toBeNull();
    expect(verifyOAuthState({ cookie: "garbage", state, userId: "user-1" })).toBeNull();
  });

  it("expires after ten minutes", () => {
    vi.useFakeTimers();
    try {
      const { state, cookie } = createOAuthState("user-1", "/onboarding");
      vi.advanceTimersByTime(9 * 60_000);
      expect(verifyOAuthState({ cookie, state, userId: "user-1" })).toBe("/onboarding");
      vi.advanceTimersByTime(2 * 60_000);
      expect(verifyOAuthState({ cookie, state, userId: "user-1" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("issues a fresh state each time", () => {
    expect(createOAuthState("u", "/onboarding").state).not.toBe(createOAuthState("u", "/onboarding").state);
  });
});

describe("authorize URLs", () => {
  it("carry the state, the callback, and no GitHub scope", () => {
    const url = new URL(githubAuthorizeUrl("abc"));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("state")).toBe("abc");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/verify\/github\/callback$/);
    expect(url.searchParams.has("scope")).toBe(false);
  });

  it("always asks GitHub to show its account picker", () => {
    expect(new URL(githubAuthorizeUrl("abc")).searchParams.get("prompt")).toBe("select_account");
  });

  it("asks ORCID for the authenticate scope only", () => {
    const url = new URL(orcidAuthorizeUrl("abc"));
    expect(url.pathname).toBe("/oauth/authorize");
    expect(url.searchParams.get("scope")).toBe("/authenticate");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("abc");
  });
});

describe("verifyFeedback", () => {
  it("maps codes to calm messages and never echoes arbitrary text", () => {
    expect(verifyFeedback({ verified: "github" })).toEqual({ tone: "ok", message: "GitHub is connected." });
    expect(verifyFeedback({ verify_error: "used", provider: "orcid" })?.message).toContain("ORCID");
    // The member who hit it may be the one who connected it to another account of theirs: say how to move it.
    expect(verifyFeedback({ verify_error: "used", provider: "github" })?.message).toMatch(/disconnect it under Settings and Identity/);
    expect(verifyFeedback({ verify_error: "<script>", provider: "github" })).toBeNull();
    expect(verifyFeedback({ verified: "<b>x</b>" })).toBeNull();
    expect(verifyFeedback({})).toBeNull();
  });
});

describe("verifyFeedback error codes", () => {
  it("gives every error its code, and offers a report only where the member cannot fix it", () => {
    for (const slug of Object.keys(VERIFY_ERRORS) as VerifyErrorSlug[]) {
      const fb = verifyFeedback({ verify_error: slug, provider: "github" });
      expect(fb?.tone).toBe("error");
      expect(fb?.code).toBe(VERIFY_ERRORS[slug].code);
      expect(fb?.report?.href).toBe(VERIFY_ERRORS[slug].report ? `/report-bug?error=${VERIFY_ERRORS[slug].code}&provider=github` : undefined);
    }
  });

  it("keeps codes unique and shaped like V123", () => {
    const codes = Object.values(VERIFY_ERRORS).map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^V\d{3}$/);
  });

  it("calls a spent sign-in code V113 and does not ask for a report, since trying again is the fix", () => {
    const fb = verifyFeedback({ verify_error: "reused", provider: "github" });
    expect(fb?.code).toBe("V113");
    expect(fb?.message).toMatch(/already used/);
    expect(fb?.report).toBeUndefined();
  });

  it("offers no report for an unknown provider", () => {
    expect(verifyFeedback({ verify_error: "rejected", provider: "evil" })?.report).toBeUndefined();
  });
});

describe("classifyOAuthError", () => {
  it("names what went wrong without leaking driver text", () => {
    expect(classifyOAuthError(new UserError("x", "already_used")).slug).toBe("used");
    expect(classifyOAuthError(new UserError("x", "suspended")).slug).toBe("blocked");
    expect(classifyOAuthError(new OAuthError("GitHub token exchange failed")).slug).toBe("rejected");
    // A spent or expired one-time code is its own outcome; any other provider answer stays a rejection with the provider's words.
    const spent = classifyOAuthError(new OAuthError("GitHub token exchange failed: bad_verification_code", "rejected", "bad_verification_code"));
    expect(spent).toEqual({ slug: "reused", detail: "GitHub token exchange failed: bad_verification_code" });
    const config = classifyOAuthError(new OAuthError("GitHub token exchange failed: incorrect_client_credentials", "rejected", "incorrect_client_credentials"));
    expect(config.slug).toBe("rejected");
    expect(config.detail).toContain("incorrect_client_credentials");
    expect(classifyOAuthError(new OAuthError("ORCID token exchange failed: invalid_grant", "rejected", "invalid_grant")).slug).toBe("rejected");
    // ORCID's "Reused authorization code" is the same thing as GitHub's spent code.
    expect(classifyOAuthError(new OAuthError("ORCID token exchange failed: invalid_grant (Reused authorization code)", "rejected", "reused_authorization_code")).slug).toBe("reused");
    expect(classifyOAuthError(new OAuthError("GitHub profile could not be read", "profile")).slug).toBe("profile");
    expect(classifyOAuthError(new DOMException("t", "TimeoutError")).slug).toBe("unreachable");
    expect(classifyOAuthError(new TypeError("fetch failed")).slug).toBe("unreachable");
    const other = classifyOAuthError(Object.assign(new Error("password=hunter2 failed"), { code: "57P01" }));
    expect(other.slug).toBe("failed");
    expect(other.detail).not.toContain("hunter2");
  });
});

describe("docs", () => {
  it("lists every verification error code in docs/deployment.md", async () => {
    const { readFileSync } = await import("node:fs");
    const doc = readFileSync("docs/deployment.md", "utf8");
    for (const e of Object.values(VERIFY_ERRORS)) expect(doc).toContain(`\`${e.code}\``);
  });
});

describe("mayBeRepeatedSignIn", () => {
  it("covers a spent GitHub or ORCID code, and ORCID's bare invalid_grant, and nothing else", () => {
    const refused = (reason: string | null) => new OAuthError("x", "rejected", reason);
    expect(mayBeRepeatedSignIn(refused("bad_verification_code"))).toBe(true);
    expect(mayBeRepeatedSignIn(refused("reused_authorization_code"))).toBe(true);
    expect(mayBeRepeatedSignIn(refused("invalid_grant"))).toBe(true);
    expect(mayBeRepeatedSignIn(refused("incorrect_client_credentials"))).toBe(false);
    expect(mayBeRepeatedSignIn(refused("redirect_uri_mismatch"))).toBe(false);
    expect(mayBeRepeatedSignIn(refused(null))).toBe(false);
    expect(mayBeRepeatedSignIn(new OAuthError("x", "profile", "bad_verification_code"))).toBe(false);
    expect(mayBeRepeatedSignIn(new TypeError("fetch failed"))).toBe(false);
  });
});
