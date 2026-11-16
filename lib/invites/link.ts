/**
 * Invitation links (pure, shared by server code, tests and the proxy).
 *
 * The long form is `<app url>/join/<code>`. When INVITE_LINK_BASE_URL is set (https://joinpn.com) links are
 * `<base>/<code>` instead, which is shorter to read out and paste. joinpn.com redirects to the app with the path kept
 * (the Cloudflare redirect rule in docs/deployment.md), and the app turns `/<code>` into `/join/<code>` (proxy.ts).
 * Long links keep working, so links already sent never break.
 */

/** A bare invitation code as a whole path: `/PN-7K2M-QX9D`, optionally with a trailing slash. */
export const SHORT_CODE_PATH = /^\/(PN-[A-Z0-9]{4}-[A-Z0-9]{4})\/?$/i;

/** The short-link origin from INVITE_LINK_BASE_URL: an https origin and nothing else, or null (unset or unusable). */
export function parseInviteLinkBase(raw: string | undefined | null): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.hash || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Everything before the code: `https://joinpn.com/` when short links are on, else `<app url>/join/`. */
export function inviteLinkPrefix(base: string | null, appUrl: string): string {
  return base ? `${base}/` : `${appUrl}/join/`;
}
