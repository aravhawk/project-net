import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const req = (auth?: string) => new Request("http://localhost/api/cron/maintenance", { headers: auth ? { authorization: auth } : {} });

describe("GET /api/cron/maintenance", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails closed without a configured secret", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const { GET } = await import("./route");
    expect((await GET(req("Bearer anything"))).status).toBe(401);
    expect((await GET(req())).status).toBe(401);
  });

  it("rejects a missing or wrong bearer token", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const { GET } = await import("./route");
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer nope"))).status).toBe(401);
    expect((await GET(req("s3cret"))).status).toBe(401);
  });

  it("moves on to the later steps when one step hangs (#15)", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.doMock("@/lib/uploads/service", () => ({ retryPendingUploads: () => new Promise(() => undefined) }));
    const { GET } = await import("./route");
    await (await import("@/lib/db")).getDb();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = GET(req("Bearer s3cret"));
      await vi.advanceTimersByTimeAsync(13_000);
      const body = (await (await pending).json()) as Record<string, unknown>;
      expect(body.uploads).toEqual({ timedOut: true });
      expect(body).toHaveProperty("invitesExpired");
      expect(body).toHaveProperty("rateLimitsPruned");
    } finally {
      vi.useRealTimers();
      vi.doUnmock("@/lib/uploads/service");
    }
  });

  it("expires invites, prunes old rate limit windows, and reports each step", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const { getDb } = await import("@/lib/db");
    const { invites, rateLimits, users } = await import("@/lib/db/schema");
    const db = await getDb();
    const [u] = await db.insert(users).values({ email: "cron@example.org", handle: "cron_user", legalName: "Cron User", status: "active" }).returning();
    await db.insert(invites).values({ code: "PN-CRON-0001", issuerId: u.id, status: "open", expiresAt: new Date(Date.now() - 1000) });
    const old = new Date(Date.now() - 3 * 86400_000);
    const fresh = new Date();
    await db.insert(rateLimits).values([
      { key: "flag:old", windowStart: old, count: 1 },
      { key: "flag:new", windowStart: fresh, count: 1 },
    ]);

    const { GET } = await import("./route");
    const res = await GET(req("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.invitesExpired).toBeGreaterThanOrEqual(1);
    expect(body.rateLimitsPruned).toBeGreaterThanOrEqual(1);
    expect(body.uploads).toMatchObject({ checked: 0 });

    const keys = (await db.select().from(rateLimits)).map((r) => r.key);
    expect(keys).toContain("flag:new");
    expect(keys).not.toContain("flag:old");
  });
});
