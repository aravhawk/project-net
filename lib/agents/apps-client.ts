import "server-only";
import { isProductionRuntime } from "@/lib/env";
import { getAgentProxySecret } from "./env";
import { signBody } from "./signing";

const DELETE_TIMEOUT_MS = 20_000;
const RECEIPT_TIMEOUT_MS = 10_000;

/**
 * Asks the member-apps Worker whether `version` of an app is the live one (`POST /_deploy/<slug>/<version>/receipt`, signed).
 * A run publishes a version named after its run id, so this is the durable record that a build finished its work even when
 * its final report never reached the app. Without `APPS_WORKER_URL` (development) nothing was ever published.
 */
export async function isVersionPublished(slug: string, version: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const base = process.env.APPS_WORKER_URL?.trim();
  if (!base) return false;
  const body = JSON.stringify({ slug, version });
  const res = await fetchImpl(`${base.replace(/\/+$/, "")}/_deploy/${encodeURIComponent(slug)}/${encodeURIComponent(version)}/receipt`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await signBody(getAgentProxySecret(), body)) },
    body,
    signal: AbortSignal.timeout(RECEIPT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`The apps Worker could not confirm the receipt for ${slug} (${res.status}).`);
  return ((await res.json()) as { published?: unknown }).published === true;
}

/**
 * Removes an app from the member-apps Worker: its served files and every saved copy of its source
 * (`DELETE /_deploy/<slug>`, signed with the shared secret, docs/agents-protocol.md). Deleting an app that is already gone
 * succeeds, so a retry after a partial failure is safe. Without `APPS_WORKER_URL` nothing was ever deployed in development,
 * so it does nothing there; in production a missing URL is an error, because the app could not be erased.
 */
export async function deleteMemberApp(slug: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const base = process.env.APPS_WORKER_URL?.trim();
  if (!base) {
    if (isProductionRuntime) throw new Error("APPS_WORKER_URL must be set to delete member apps.");
    return;
  }
  const body = JSON.stringify({ slug });
  const res = await fetchImpl(`${base.replace(/\/+$/, "")}/_deploy/${encodeURIComponent(slug)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json", ...(await signBody(getAgentProxySecret(), body)) },
    body,
    signal: AbortSignal.timeout(DELETE_TIMEOUT_MS),
  });
  await res.arrayBuffer().catch(() => undefined);
  if (!res.ok) throw new Error(`The apps Worker refused to delete ${slug} (${res.status}).`);
}
