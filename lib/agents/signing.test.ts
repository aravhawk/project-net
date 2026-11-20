import { describe, expect, it } from "vitest";
import { signBody, signToken, verifyBody, verifyToken } from "./signing";

const SECRET = "test-secret-that-is-long-enough-1234";

describe("tokens", () => {
  it("verifies a genuine token and returns its subject", async () => {
    const token = await signToken(SECRET, "run", "run-123", 60, 1_000_000);
    expect(await verifyToken(SECRET, token, "run", 1_030_000)).toBe("run-123");
  });

  it("rejects expired, tampered, wrong-scope and wrong-key tokens", async () => {
    const token = await signToken(SECRET, "run", "run-123", 60, 1_000_000);
    expect(await verifyToken(SECRET, token, "run", 1_061_000)).toBeNull();
    expect(await verifyToken(SECRET, token.replace("run-123", "run-124"), "run", 1_030_000)).toBeNull();
    expect(await verifyToken(SECRET, token, "deploy", 1_030_000)).toBeNull();
    expect(await verifyToken(SECRET, token, "source", 1_030_000)).toBeNull();
    expect(await verifyToken("another-secret-another-secret-1234", token, "run", 1_030_000)).toBeNull();
    expect(await verifyToken(SECRET, "garbage", "run")).toBeNull();
  });

  it("verifies an artifact token only for the artifact scope", async () => {
    const token = await signToken(SECRET, "artifact", "lk-123", 60, 1_000_000);
    expect(await verifyToken(SECRET, token, "artifact", 1_030_000)).toBe("lk-123");
    for (const scope of ["run", "deploy", "source"] as const) {
      expect(await verifyToken(SECRET, token, scope, 1_030_000)).toBeNull();
      expect(await verifyToken(SECRET, await signToken(SECRET, scope, "lk-123", 60, 1_000_000), "artifact", 1_030_000)).toBeNull();
    }
  });
});

describe("body signatures", () => {
  it("accepts a fresh signature and rejects a changed body or a stale timestamp", async () => {
    const headers = await signBody(SECRET, '{"a":1}', 5_000_000);
    const parts = { timestamp: headers["x-pn-timestamp"], signature: headers["x-pn-signature"] };
    expect(await verifyBody(SECRET, '{"a":1}', parts, 5_010_000)).toBe(true);
    expect(await verifyBody(SECRET, '{"a":2}', parts, 5_010_000)).toBe(false);
    expect(await verifyBody(SECRET, '{"a":1}', parts, 5_400_000)).toBe(false);
    expect(await verifyBody(SECRET, '{"a":1}', { timestamp: null, signature: null })).toBe(false);
  });
});
