/**
 * What a sandbox may reach (docs/agents.md section 7, plus the two PN hosts from section 7a). Everything else is denied.
 * Pure, so the allowlist can be tested without the vendor SDK.
 */

/**
 * npm, GitHub and its content hosts. E2B wildcards do not match the apex domain, so `githubusercontent.com` is listed
 * next to `*.githubusercontent.com`.
 */
export const BASE_EGRESS_HOSTS = [
  "registry.npmjs.org",
  "github.com",
  "*.github.com",
  "codeload.github.com",
  "githubusercontent.com",
  "*.githubusercontent.com",
] as const;

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** The base list plus the host of the LLM proxy (LLM_PROXY_URL) and of the member-apps Worker (APPS_WORKER_URL). */
export function buildEgressAllowlist(hosts: { proxyUrl?: string; appsWorkerUrl?: string }): string[] {
  const extra = [hostOf(hosts.proxyUrl), hostOf(hosts.appsWorkerUrl)].filter((host): host is string => host !== null);
  return [...new Set([...BASE_EGRESS_HOSTS, ...extra])];
}
