import { describe, expect, it, vi } from "vitest";
import { createOAuthState, githubAuthorizeUrl, orcidAuthorizeUrl, safeReturnPath, verifyFeedback, verifyOAuthState } from "./oauth";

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
