import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { reviewTarget, validSignature } from "./webhook";

const payload = (over: { action?: string; draft?: boolean; headRepo?: string | null } = {}) => ({
  action: over.action ?? "synchronize",
  number: 7,
  repository: { full_name: "acme/app" },
  pull_request: { draft: over.draft ?? false, head: { sha: "abc123", repo: over.headRepo === null ? null : { full_name: over.headRepo ?? "acme/app" } } },
});

describe("validSignature", () => {
  const body = '{"a":1}';
  const sign = (secret: string) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

  it("accepts the signature made with the shared secret", () => {
    expect(validSignature("s3cret", body, sign("s3cret"))).toBe(true);
  });

  it("rejects a wrong secret, a changed body, a missing header and a malformed one", () => {
    expect(validSignature("s3cret", body, sign("other"))).toBe(false);
    expect(validSignature("s3cret", body + " ", sign("s3cret"))).toBe(false);
    expect(validSignature("s3cret", body, null)).toBe(false);
    expect(validSignature("s3cret", body, "sha256=zz")).toBe(false);
    expect(validSignature("s3cret", body, "sha1=" + "0".repeat(40))).toBe(false);
  });
});

describe("reviewTarget", () => {
  it("returns the pull request for each action that carries new code", () => {
    for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) {
      expect(reviewTarget("pull_request", payload({ action }))).toEqual({ repository: "acme/app", number: 7, headSha: "abc123" });
    }
  });

  it("ignores other events and actions, drafts, forks and malformed payloads", () => {
    expect(reviewTarget("push", payload())).toBeNull();
    expect(reviewTarget("pull_request", payload({ action: "labeled" }))).toBeNull();
    expect(reviewTarget("pull_request", payload({ draft: true }))).toBeNull();
    expect(reviewTarget("pull_request", payload({ headRepo: "someone/app" }))).toBeNull();
    expect(reviewTarget("pull_request", payload({ headRepo: null }))).toBeNull();
    expect(reviewTarget("pull_request", { action: "opened" })).toBeNull();
  });
});
