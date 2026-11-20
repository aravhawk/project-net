import { isProductionRuntime, onNetlifyDeployment } from "@/lib/env";
import type { E2BProviderConfig } from "./e2b";
import type { FakeSandboxOptions } from "./fake";
import type { SandboxProvider } from "./types";

export * from "./types";

/**
 * The fake provider replays a recorded run on the local disk, so it must never stand in for E2B where real members'
 * data can live. Same reasoning as `devAuthEnabled` in lib/env.ts: off in a production runtime and on any Netlify deploy.
 */
export const fakeSandboxAllowed = !isProductionRuntime && !onNetlifyDeployment;

/**
 * Kept on globalThis, not in a module variable: in `next dev` each route and server action gets its own copy of this
 * module, and the fake provider's sandboxes (what the dev preview route serves) must be the ones the scheduler created.
 */
const globalForProvider = globalThis as typeof globalThis & { __pnSandboxProvider?: SandboxProvider };

/** The provider settings the environment holds, or null when E2B is not configured. */
export function e2bConfigFromEnv(env: Record<string, string | undefined> = process.env): E2BProviderConfig | null {
  if (!env.E2B_API_KEY) return null;
  return {
    apiKey: env.E2B_API_KEY,
    template: env.E2B_TEMPLATE || undefined,
    proxyUrl: env.LLM_PROXY_URL || undefined,
    appsWorkerUrl: env.APPS_WORKER_URL || undefined,
  };
}

/**
 * E2B when E2B_API_KEY is set, otherwise the fake. In a production runtime without a key this throws: a missing key
 * must stop runs, not quietly replay a recording. `fake` carries the callbacks the app feeds its ingestion with; it is
 * read once, when the fake is first created. The result is cached for the life of the process.
 */
export async function getSandboxProvider(options: { fake?: FakeSandboxOptions } = {}): Promise<SandboxProvider> {
  if (globalForProvider.__pnSandboxProvider) return globalForProvider.__pnSandboxProvider;
  const config = e2bConfigFromEnv();
  if (config) {
    const { E2BSandboxProvider } = await import("./e2b");
    return (globalForProvider.__pnSandboxProvider = new E2BSandboxProvider(config));
  }
  if (!fakeSandboxAllowed) throw new Error("E2B_API_KEY must be set in production: the fake sandbox is not available there.");
  const { FakeSandboxProvider } = await import("./fake");
  return (globalForProvider.__pnSandboxProvider = new FakeSandboxProvider(options.fake));
}

/** Forgets the cached provider. For tests and for a dev server that changes its environment. */
export function resetSandboxProvider(): void {
  globalForProvider.__pnSandboxProvider = undefined;
}
