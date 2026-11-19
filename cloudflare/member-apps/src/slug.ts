/** Slugs are 3 to 39 characters of lowercase letters, digits and hyphens, starting with a letter or digit. */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,38}$/;

/** Names that would collide with infrastructure, mail, brands or the Worker's own routes. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "_deploy",
  "www",
  "api",
  "admin",
  "app",
  "apps",
  "assets",
  "static",
  "cdn",
  "media",
  "mail",
  "email",
  "smtp",
  "imap",
  "pop",
  "mx",
  "ftp",
  "ns1",
  "ns2",
  "root",
  "localhost",
  "support",
  "help",
  "status",
  "blog",
  "docs",
  "dev",
  "staging",
  "test",
  "login",
  "signin",
  "signup",
  "auth",
  "account",
  "dashboard",
  "billing",
  "security",
  "abuse",
  "postmaster",
  "hostmaster",
  "webmaster",
  "workers",
  "cloudflare",
  "projectnet",
  "theprojectnet",
  "joinpn",
]);

/**
 * True when `slug` may name an app. Beyond the pattern, a trailing hyphen and the `xn--` prefix are refused because
 * neither is a valid hostname label in subdomain mode.
 */
export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !slug.endsWith("-") && !slug.startsWith("xn--") && !RESERVED_SLUGS.has(slug);
}
