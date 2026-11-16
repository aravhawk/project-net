/**
 * The one-time notes a sign-in callback leaves on the page it returns to (`?verified=orcid`, `?verify_error=rejected&provider=orcid`).
 * They exist so the page can say what just happened. They are not part of the address, so the page removes them once it
 * has read them: a reload then shows the normal page instead of the same message again. No server-only imports, the
 * browser uses this too.
 */
export const VERIFY_PARAMS = ["verified", "verify_error", "provider"] as const;

/** `href` without the one-time notes. Anything else in the query or hash is kept. A non-URL comes back unchanged. */
export function withoutVerifyParams(href: string): string {
  let url: URL;
  try {
    url = new URL(href, "https://placeholder.invalid");
  } catch {
    return href;
  }
  for (const name of VERIFY_PARAMS) url.searchParams.delete(name);
  return `${url.pathname}${url.search}${url.hash}`;
}
