import "server-only";
import { isProductionRuntime } from "@/lib/env";
import { getAgentProxySecret } from "./env";
import { signBody } from "./signing";

const DELETE_TIMEOUT_MS = 20_000;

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
