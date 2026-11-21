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

/**
 * The exact names the sandbox's programs look up. The sandbox has no DNS server (`dnsServers: []`, so 8.8.8.8 is not an open
 * door out), and E2B only matches an allowed domain by the name in the request, so each name has to resolve locally: they are
 * pinned in /etc/hosts to `PINNED_ADDRESS`. Any public address works, because E2B connects to the name, not the address.
 * A wildcard in the allowlist cannot be pinned, so the hosts the runner really uses under each one are named here.
 */
export const PINNED_ADDRESS = "1.1.1.1";
export const BASE_PINNED_HOSTS = [
  "registry.npmjs.org",
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
] as const;

/** The lines to append to /etc/hosts: the base hosts plus the LLM proxy and the member-apps Worker. */
export function buildHostsEntries(hosts: { proxyUrl?: string; appsWorkerUrl?: string }): string[] {
  const extra = [hostOf(hosts.proxyUrl), hostOf(hosts.appsWorkerUrl)].filter((host): host is string => host !== null);
  return [...new Set([...BASE_PINNED_HOSTS, ...extra])].map((host) => `${PINNED_ADDRESS} ${host}`);
}

/** The base list plus the host of the LLM proxy (LLM_PROXY_URL) and of the member-apps Worker (APPS_WORKER_URL). */
export function buildEgressAllowlist(hosts: { proxyUrl?: string; appsWorkerUrl?: string }): string[] {
  const extra = [hostOf(hosts.proxyUrl), hostOf(hosts.appsWorkerUrl)].filter((host): host is string => host !== null);
  return [...new Set([...BASE_EGRESS_HOSTS, ...extra])];
}
