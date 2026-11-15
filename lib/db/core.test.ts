import { afterEach, describe, expect, it, vi } from "vitest";

describe("getDb in production runtime", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    delete (globalThis as { __pnDb?: unknown }).__pnDb;
  });

  it("refuses to start without DATABASE_URL and never falls back to PGlite", async () => {
    vi.resetModules();
    delete (globalThis as { __pnDb?: unknown }).__pnDb;
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PN_DEPLOY_CONTEXT", "production");
    vi.stubEnv("DATABASE_URL", "");
    const { getDb } = await import("./core");
    await expect(getDb()).rejects.toThrow(/DATABASE_URL is not set/);
    // a failed start is not cached: the next call fails the same way instead of returning a half-built database
    await expect(getDb()).rejects.toThrow(/DATABASE_URL is not set/);
  });

  it("still uses the local database in a plain build or test without DATABASE_URL", async () => {
    vi.resetModules();
    delete (globalThis as { __pnDb?: unknown }).__pnDb;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PN_DEPLOY_CONTEXT", "");
    vi.stubEnv("DATABASE_URL", "");
    const { getDb } = await import("./core");
    const db = await getDb();
    expect(db).toBeTruthy();
  });
});
