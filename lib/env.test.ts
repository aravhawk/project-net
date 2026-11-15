import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** `lib/env.ts` computes its flags at import, so each case stubs the environment and re-imports it. */
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const key of ["NODE_ENV", "PN_DEPLOY_CONTEXT", "PN_PRODUCTION", "PN_ALLOW_DEV_AUTH", "DATABASE_URL", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY", "PN_SESSION_SECRET"]) {
    vi.stubEnv(key, "");
  }
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import("./env");
}

describe("development auth", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  it("is on in local development without Clerk", async () => {
    expect((await load({ NODE_ENV: "development" })).devAuthEnabled).toBe(true);
    expect((await load({ NODE_ENV: "test" })).devAuthEnabled).toBe(true);
  });

  it("is never on with Clerk configured", async () => {
    const env = { NODE_ENV: "development", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_x", CLERK_SECRET_KEY: "sk_test_x" };
    expect((await load(env)).devAuthEnabled).toBe(false);
  });

  it("is never on for a Netlify production deploy, deploy preview or branch deploy, whatever the flags say", async () => {
    for (const PN_DEPLOY_CONTEXT of ["production", "deploy-preview", "branch-deploy"]) {
      expect((await load({ NODE_ENV: "production", PN_DEPLOY_CONTEXT, PN_ALLOW_DEV_AUTH: "1" })).devAuthEnabled).toBe(false);
      expect((await load({ NODE_ENV: "development", PN_DEPLOY_CONTEXT })).devAuthEnabled).toBe(false);
    }
  });

  it("needs an explicit flag in a local production build, and never with a real database", async () => {
    expect((await load({ NODE_ENV: "production" })).devAuthEnabled).toBe(false);
    expect((await load({ NODE_ENV: "production", PN_ALLOW_DEV_AUTH: "1" })).devAuthEnabled).toBe(true);
    expect((await load({ NODE_ENV: "production", PN_ALLOW_DEV_AUTH: "1", DATABASE_URL: "postgres://x" })).devAuthEnabled).toBe(false);
    expect((await load({ NODE_ENV: "production", PN_PRODUCTION: "1", PN_ALLOW_DEV_AUTH: "1" })).devAuthEnabled).toBe(false);
  });
});

describe("production runtime", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is a production build on a Netlify deploy, or with PN_PRODUCTION=1, and not a plain local or CI build", async () => {
    expect((await load({ NODE_ENV: "production", PN_DEPLOY_CONTEXT: "production" })).isProductionRuntime).toBe(true);
    expect((await load({ NODE_ENV: "production", PN_DEPLOY_CONTEXT: "deploy-preview" })).isProductionRuntime).toBe(true);
    expect((await load({ NODE_ENV: "production", PN_PRODUCTION: "1" })).isProductionRuntime).toBe(true);
    expect((await load({ NODE_ENV: "production" })).isProductionRuntime).toBe(false);
    expect((await load({ NODE_ENV: "development", PN_DEPLOY_CONTEXT: "production" })).isProductionRuntime).toBe(false);
  });

  it("refuses a missing, default or short session secret, and accepts a real one", async () => {
    const prod = { NODE_ENV: "production", PN_DEPLOY_CONTEXT: "production" };
    const missing = await load(prod);
    expect(() => missing.getSessionSecret()).toThrow(/PN_SESSION_SECRET/);
    const dflt = await load({ ...prod, PN_SESSION_SECRET: "dev-only-insecure-secret-change-me" });
    expect(() => dflt.getSessionSecret()).toThrow(/PN_SESSION_SECRET/);
    const short = await load({ ...prod, PN_SESSION_SECRET: "short" });
    expect(() => short.getSessionSecret()).toThrow(/PN_SESSION_SECRET/);
    const good = await load({ ...prod, PN_SESSION_SECRET: "s".repeat(40) });
    expect(good.getSessionSecret()).toBe("s".repeat(40));
  });

  it("falls back to the development secret only outside production", async () => {
    const dev = await load({ NODE_ENV: "development" });
    expect(dev.getSessionSecret()).toBe(dev.DEV_SESSION_SECRET);
  });
});

describe("startup assertion", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does nothing outside production runtime (CI builds without secrets)", async () => {
    await load({ NODE_ENV: "production" });
    const { assertRuntimeConfig } = await import("./startup");
    expect(() => assertRuntimeConfig({})).not.toThrow();
  });

  it("throws one message listing every problem in production runtime", async () => {
    await load({ NODE_ENV: "production", PN_DEPLOY_CONTEXT: "production" });
    const { assertRuntimeConfig } = await import("./startup");
    const err = (() => {
      try {
        assertRuntimeConfig({ PN_DEPLOY_CONTEXT: "production" });
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err?.message).toMatch(/DATABASE_URL/);
    expect(err?.message).toMatch(/CRON_SECRET/);
    expect(err?.message).toMatch(/PN_SESSION_SECRET/);
  });
});

describe("Netlify deploy context", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("tells production, previews and local apart", async () => {
    const prod = await load({ NODE_ENV: "production", PN_DEPLOY_CONTEXT: "production" });
    expect([prod.onNetlifyDeployment, prod.onPreviewDeployment]).toEqual([true, false]);
    for (const ctx of ["deploy-preview", "branch-deploy"]) {
      const preview = await load({ NODE_ENV: "production", PN_DEPLOY_CONTEXT: ctx });
      expect([preview.onNetlifyDeployment, preview.onPreviewDeployment]).toEqual([true, true]);
    }
    // `netlify dev` and plain local builds are not deployments.
    for (const ctx of ["dev", ""]) {
      const local = await load({ NODE_ENV: "production", PN_DEPLOY_CONTEXT: ctx });
      expect([local.onNetlifyDeployment, local.isProductionRuntime]).toEqual([false, false]);
    }
  });
});
