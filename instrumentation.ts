/**
 * Runs once when a server instance starts, before it serves traffic. In production runtime it validates the
 * environment and refuses to start with one readable message listing everything missing (lib/startup.ts).
 *
 * Not executed at build or prerender time, so CI builds without secrets are unaffected. The NEXT_PHASE guard is a second
 * safeguard for that, and `assertRuntimeConfig` itself is a no-op outside production runtime (see lib/env.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { assertRuntimeConfig } = await import("@/lib/startup");
  assertRuntimeConfig();
}
