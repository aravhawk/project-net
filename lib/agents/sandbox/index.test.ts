import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  (globalThis as { __pnSandboxProvider?: unknown }).__pnSandboxProvider = undefined;
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.doUnmock("@/lib/env");
});

async function load(env: { isProductionRuntime: boolean; onNetlifyDeployment: boolean }) {
  vi.doMock("@/lib/env", () => env);
  vi.doMock("e2b", () => ({ Sandbox: {}, ALL_TRAFFIC: "0.0.0.0/0", RateLimitError: class {}, ServiceBusyError: class {}, SandboxError: class {}, CommandExitError: class {} }));
  return import("./index");
}

describe("getSandboxProvider", () => {
  it("gives the fake in development without a key, once", async () => {
    vi.stubEnv("E2B_API_KEY", "");
    const mod = await load({ isProductionRuntime: false, onNetlifyDeployment: false });
    const provider = await mod.getSandboxProvider();
    expect(provider.name).toBe("fake");
    expect(await mod.getSandboxProvider()).toBe(provider);
    mod.resetSandboxProvider();
    expect(await mod.getSandboxProvider()).not.toBe(provider);
  });

  it("gives E2B when the key is set", async () => {
    vi.stubEnv("E2B_API_KEY", "key");
    const mod = await load({ isProductionRuntime: false, onNetlifyDeployment: false });
    expect((await mod.getSandboxProvider()).name).toBe("e2b");
  });

  it("never gives the fake in a production runtime or on a Netlify deploy", async () => {
    vi.stubEnv("E2B_API_KEY", "");
    for (const env of [
      { isProductionRuntime: true, onNetlifyDeployment: true },
      { isProductionRuntime: true, onNetlifyDeployment: false },
      { isProductionRuntime: false, onNetlifyDeployment: true },
    ]) {
      vi.resetModules();
      const mod = await load(env);
      expect(mod.fakeSandboxAllowed).toBe(false);
      await expect(mod.getSandboxProvider()).rejects.toThrow(/E2B_API_KEY/);
    }
  });

  it("still gives E2B in production when the key is set", async () => {
    vi.stubEnv("E2B_API_KEY", "key");
    const mod = await load({ isProductionRuntime: true, onNetlifyDeployment: true });
    expect((await mod.getSandboxProvider()).name).toBe("e2b");
  });
});
