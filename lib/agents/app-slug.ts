/**
 * What a member app's address may be, shared by the app (lib/agents/app-slugs.ts, the build forms) and the member-apps Worker
 * (cloudflare/member-apps/src/slug.ts re-exports from here). No imports, so the Worker and client components can use it.
 *
 * An app lives at https://<slug>.joinpn.com/. The slug is a DNS label the member picks, so it is unique across all
 * members (the `app_slugs` table, lib/db/schema.ts) and never collides with a name we use ourselves (RESERVED_SLUGS).
 * Launch Kit artifacts use a namespace of their own (`lk-<run id>`), which readable slugs can never enter.
 */

/** 3 to 39 characters of lowercase letters, digits and hyphens, starting with a letter or digit. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,38}$/;
export const SLUG_MAX_LENGTH = 39;

/** How long a name freed by a deleted app or account is held before someone else may take it. */
export const SLUG_HOLD_DAYS = 30;

/** Launch Kit artifact slugs start with this (`launchKitSlug`); an app slug never does. */
export const LAUNCH_KIT_SLUG_PREFIX = "lk-";

/**
 * The artifact address of a Launch Kit run: `lk-` and the whole run id without its hyphens, 35 characters. The address is
 * both the storage path and the subject of the run's tokens, so it must be unique per run; a shorter prefix of the id would
 * let two runs share files. It is a namespace of its own: readable app addresses can never start with `lk-`, so the two never
 * collide, and Launch Kit addresses have no `app_slugs` row.
 */
export const launchKitSlug = (runId: string): string => `${LAUNCH_KIT_SLUG_PREFIX}${runId.replaceAll("-", "")}`;

/**
 * Names an app may not take, because they are, or could become, something else on joinpn.com or the Worker.
 *
 * RULE: every DNS record in the joinpn.com zone (Cloudflare) must have its label here, added in the same change as the
 * record. A member app at `send` would shadow the mail CNAME and break mail. `app-slug.test.ts` lists the labels of the
 * zone as of the last change and fails if one is missing; update that list too. Labels with an underscore
 * (_dmarc, selector._domainkey) can never match SLUG_PATTERN, so they need no entry.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // The Worker's own routes.
  "_deploy",
  "_source",
  "_artifact",
  // Records in the joinpn.com zone today: mail (send is a CNAME to send.forge.rmta.net), media, the redirect from the apex.
  "send",
  "www",
  "media",
  "mail",
  "email",
  "em",
  "smtp",
  "imap",
  "pop",
  "mx",
  "ses",
  "bounce",
  "mailfrom",
  "reply",
  "noreply",
  "no-reply",
  "feedback",
  "dkim",
  "spf",
  "dmarc",
  "webmail",
  "autoconfig",
  "autodiscover",
  // Sign-in and the app's own surfaces, in case any of it ever moves or gets a vanity address.
  "clerk",
  "clkmail",
  "clk",
  "clk2",
  "accounts",
  "account",
  "auth",
  "login",
  "signin",
  "signup",
  "join",
  "invite",
  "invites",
  "links",
  "link",
  "track",
  "go",
  "api",
  "admin",
  "app",
  "apps",
  "dashboard",
  "billing",
  "build",
  "legal",
  "terms",
  "privacy",
  "conduct",
  // Infrastructure and hosting.
  "assets",
  "static",
  "cdn",
  "ns1",
  "ns2",
  "ns3",
  "ns4",
  "ftp",
  "root",
  "localhost",
  "workers",
  "cloudflare",
  "netlify",
  "e2b",
  "github",
  "proxy",
  "llm",
  "llm-proxy",
  "member-apps",
  "pn-llm-proxy",
  "pn-member-apps",
  "preview",
  "sandbox",
  // Roles and the usual impersonation targets.
  "support",
  "help",
  "status",
  "blog",
  "docs",
  "dev",
  "staging",
  "test",
  "security",
  "abuse",
  "postmaster",
  "hostmaster",
  "webmaster",
  // The brand.
  "projectnet",
  "theprojectnet",
  "project-net",
  "joinpn",
  "pn",
]);

export type SlugProblem = "short" | "long" | "invalid" | "reserved";

export const SLUG_PROBLEM_MESSAGES: Record<SlugProblem, string> = {
  short: "Use at least 3 letters or digits.",
  long: `Use ${SLUG_MAX_LENGTH} characters or fewer.`,
  invalid: "Use lowercase letters, digits and single hyphens, starting with a letter or digit and not ending with a hyphen.",
  reserved: "That address is reserved. Pick another.",
};

/**
 * Turns a name into an address: lowercase, accents dropped, every run of other characters one hyphen, no hyphen at either
 * end, at most 39 characters. The result may still be too short or reserved; `slugProblem` says.
 */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, "");
}

/**
 * Why `slug` cannot name an app, or null when it can. Beyond the pattern, a trailing hyphen, a double hyphen (which also
 * covers the `xn--` prefix) and the `lk-` prefix are refused: none is a safe hostname label for a member app in subdomain
 * mode, and `lk-` belongs to Launch Kit.
 */
export function slugProblem(slug: string): SlugProblem | null {
  if (slug.length < 3 && /^[a-z0-9-]*$/.test(slug)) return "short";
  if (slug.length > SLUG_MAX_LENGTH && /^[a-z0-9-]*$/.test(slug)) return "long";
  if (!SLUG_PATTERN.test(slug) || slug.endsWith("-") || slug.includes("--")) return "invalid";
  if (RESERVED_SLUGS.has(slug) || slug.startsWith(LAUNCH_KIT_SLUG_PREFIX)) return "reserved";
  return null;
}

/** True when `slug` is a Launch Kit artifact address: `lk-` and a valid label. */
export function isArtifactSlug(slug: string): boolean {
  return slug.startsWith(LAUNCH_KIT_SLUG_PREFIX) && SLUG_PATTERN.test(slug) && !slug.endsWith("-") && !slug.includes("--");
}
