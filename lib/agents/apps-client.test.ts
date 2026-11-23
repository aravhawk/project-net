import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteMemberApp, isVersionPublished } from "./apps-client";
import { verifyBody } from "./signing";

const SECRET = "apps-client-secret-that-is-long-enough-123";

beforeEach(() => {
  vi.stubEnv("AGENT_PROXY_SECRET", SECRET);
  vi.stubEnv("APPS_WORKER_URL", "https://apps.test/");
});
afterEach(() => vi.unstubAllEnvs());

describe("deleteMemberApp", () => {
  it("sends a signed DELETE to /_deploy/<slug> that the Worker's check accepts", async () => {
    const fetchStub = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await deleteMemberApp("study-timer-abc123", fetchStub as unknown as typeof fetch);
    const [url, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://apps.test/_deploy/study-timer-abc123");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBe(JSON.stringify({ slug: "study-timer-abc123" }));
    const headers = new Headers(init.headers);
    expect(await verifyBody(SECRET, String(init.body), { timestamp: headers.get("x-pn-timestamp"), signature: headers.get("x-pn-signature") })).toBe(true);
  });

  it("throws when the Worker refuses, so the account purge is retried", async () => {
    const fetchStub = vi.fn(async () => new Response("{}", { status: 503 }));
    await expect(deleteMemberApp("study-timer-abc123", fetchStub as unknown as typeof fetch)).rejects.toThrow(/\(503\)/);
  });

  it("does nothing without a Worker URL outside production", async () => {
    vi.stubEnv("APPS_WORKER_URL", "");
    const fetchStub = vi.fn();
    await deleteMemberApp("study-timer-abc123", fetchStub as unknown as typeof fetch);
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe("isVersionPublished", () => {
  it("sends a signed POST to the receipt route and returns what the Worker says", async () => {
    const fetchStub = vi.fn(async () => new Response(JSON.stringify({ published: true }), { status: 200 }));
    expect(await isVersionPublished("study-timer", "run-1", fetchStub as unknown as typeof fetch)).toBe(true);
    const [url, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://apps.test/_deploy/study-timer/run-1/receipt");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ slug: "study-timer", version: "run-1" }));
    const headers = new Headers(init.headers);
    expect(await verifyBody(SECRET, String(init.body), { timestamp: headers.get("x-pn-timestamp"), signature: headers.get("x-pn-signature") })).toBe(true);
  });

  it("is false when the Worker says the version is not live, and throws when it cannot answer", async () => {
    expect(await isVersionPublished("study-timer", "run-1", (async () => new Response(JSON.stringify({ published: false }))) as unknown as typeof fetch)).toBe(false);
    await expect(isVersionPublished("study-timer", "run-1", (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch)).rejects.toThrow(/\(503\)/);
  });

  it("is false without a Worker URL", async () => {
    vi.stubEnv("APPS_WORKER_URL", "");
    expect(await isVersionPublished("study-timer", "run-1", vi.fn() as unknown as typeof fetch)).toBe(false);
  });
});
