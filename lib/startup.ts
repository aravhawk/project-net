import { DEV_SESSION_SECRET, isProductionRuntime, onNetlifyDeployment, onPreviewDeployment } from "@/lib/env";
import { parseInviteLinkBase } from "@/lib/invites/link";
import { parseMediaBase } from "@/lib/media-config";
import { checkAgentEnv } from "@/lib/agents/config";
import { checkPushEnv } from "@/lib/push/config";

/**
 * Production environment validation (SPEC §11). Runs when a production server instance starts (instrumentation.ts)
 * and fails with ONE message listing everything that is missing or unsafe, so a bad deployment is obvious in the
 * first log line instead of surfacing as scattered 500s.
 *
 * It deliberately does not run at build or prerender time: CI builds have no secrets, and `isProductionRuntime`
 * is false there. See lib/env.ts for what counts as production runtime.
 */

export type EnvReport = { errors: string[]; warnings: string[]; info: string[] };
type Env = Record<string, string | undefined>;

const set = (env: Env, key: string) => Boolean(env[key]?.trim());

/**
 * `mode` "production" requires every integration. "preview" (a Netlify deploy preview or branch deploy) still requires
 * the database, auth, secrets and cron, but treats the vendor integrations (OpenAI, Nightmail) as warnings so previews stay
 * usable. Uploads need no configuration: Netlify Blobs is provided by the platform (lib/storage.ts).
 */
export function validateEnv(env: Env, mode: "production" | "preview" = "production"): EnvReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const info: string[] = [];
  const vendor = mode === "production" ? errors : warnings;

  // ---- database
  const db = env.DATABASE_URL?.trim();
  if (!db) errors.push("DATABASE_URL is not set (Neon pooled connection string). Production never uses the local database.");
  else if (!/^postgres(ql)?:\/\//i.test(db)) errors.push("DATABASE_URL must be a postgres:// connection string.");

  // ---- Clerk
  const pk = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  const sk = env.CLERK_SECRET_KEY?.trim();
  if (!pk) errors.push("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is not set.");
  else if (!/^pk_(test|live)_/.test(pk)) errors.push("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is not a Clerk publishable key (pk_...).");
  if (!sk) errors.push("CLERK_SECRET_KEY is not set.");
  else if (!/^sk_(test|live)_/.test(sk)) errors.push("CLERK_SECRET_KEY is not a Clerk secret key (sk_...).");
  if (pk && sk && /^pk_live_/.test(pk) !== /^sk_live_/.test(sk)) {
    errors.push("The Clerk publishable and secret keys belong to different instances (one live, one test).");
  }
  if (pk?.startsWith("pk_test_") && mode === "production") {
    warnings.push("Clerk is using a development instance (pk_test_). Use the production instance's pk_live_ keys for the real site.");
  }
  if (env.PN_ALLOW_DEV_AUTH === "1") errors.push("PN_ALLOW_DEV_AUTH must not be set in production (it enables a forgeable local sign-in).");
  if (!set(env, "CLERK_WEBHOOK_SIGNING_SECRET")) {
    warnings.push(
      "CLERK_WEBHOOK_SIGNING_SECRET is not set: /api/webhooks/clerk rejects every event, so email changes and account deletions in Clerk will not sync. Add the endpoint in the Clerk dashboard, then set it.",
    );
  }

  // ---- secrets
  const session = env.PN_SESSION_SECRET;
  if (!session) errors.push("PN_SESSION_SECRET is not set (32+ random characters, for example `openssl rand -base64 32`).");
  else if (session === DEV_SESSION_SECRET) errors.push("PN_SESSION_SECRET is still the development default.");
  else if (session.length < 32) errors.push("PN_SESSION_SECRET is too short (use 32+ random characters).");
  const cron = env.CRON_SECRET?.trim();
  if (!cron) errors.push("CRON_SECRET is not set. Without it /api/cron/* answer 401 and invites, uploads and account deletions are never processed.");
  else if (cron.length < 16) errors.push("CRON_SECRET is too short (use 16+ random characters).");

  // ---- public URL
  const appUrl = env.NEXT_PUBLIC_APP_URL?.trim();
  if (!appUrl) errors.push("NEXT_PUBLIC_APP_URL is not set (the canonical https URL, no trailing slash).");
  else {
    try {
      const u = new URL(appUrl);
      if (u.protocol !== "https:") errors.push("NEXT_PUBLIC_APP_URL must be an https:// URL.");
      else if (u.hostname === "localhost" || u.hostname.endsWith(".localhost")) errors.push("NEXT_PUBLIC_APP_URL points at localhost.");
      if (appUrl.endsWith("/")) warnings.push("NEXT_PUBLIC_APP_URL should not end with a slash.");
    } catch {
      errors.push("NEXT_PUBLIC_APP_URL is not a valid URL.");
    }
  }

  // ---- short invitation links (optional)
  const linkRaw = env.INVITE_LINK_BASE_URL?.trim();
  if (linkRaw) {
    const linkBase = parseInviteLinkBase(linkRaw);
    if (linkBase) info.push(`Invitation links: ${linkBase}/<code> (long links under /join/ keep working).`);
    else warnings.push("INVITE_LINK_BASE_URL is ignored: it must be an https origin with no path (https://joinpn.com). Invitation links use NEXT_PUBLIC_APP_URL/join/<code>.");
  }

  // ---- media host (Cloudflare CSAM scanning)
  const mediaRaw = env.MEDIA_BASE_URL?.trim();
  if (mediaRaw) {
    let valid = true;
    let u: URL | null = null;
    try {
      u = new URL(mediaRaw);
    } catch {
      valid = false;
      errors.push("MEDIA_BASE_URL is not a valid URL (for example https://media.joinpn.com).");
    }
    if (u && u.protocol !== "https:") {
      valid = false;
      errors.push("MEDIA_BASE_URL must be an https:// URL.");
    }
    if (u && valid) {
      if (u.pathname !== "/" || u.search || u.hash) errors.push("MEDIA_BASE_URL must be just the origin, with no path (https://media.joinpn.com).");
      if (u.hostname === "localhost" || u.hostname.endsWith(".localhost")) errors.push("MEDIA_BASE_URL points at localhost.");
      try {
        if (appUrl && new URL(appUrl).host.toLowerCase() === parseMediaBase(mediaRaw)?.host) {
          errors.push("MEDIA_BASE_URL must be a different hostname from NEXT_PUBLIC_APP_URL (for example media.<your-domain>): the media hostname is the one that sits behind Cloudflare.");
        }
      } catch {
        // an invalid NEXT_PUBLIC_APP_URL is already reported above
      }
      if (mediaRaw.endsWith("/")) warnings.push("MEDIA_BASE_URL should not end with a slash.");
    }
    const zone = set(env, "CLOUDFLARE_ZONE_ID");
    const token = set(env, "CLOUDFLARE_API_TOKEN");
    if (zone !== token) {
      warnings.push("Cache purge is half configured (needs CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN).");
    } else if (!zone) {
      warnings.push(
        "CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN are not set: a revoked or deleted image can stay cached at Cloudflare for up to 12 hours.",
      );
    }
    info.push("Media host: approved images are served from MEDIA_BASE_URL through Cloudflare.");
  } else if (mode === "production") {
    warnings.push(
      "MEDIA_BASE_URL is not set: CSAM scanning via Cloudflare is not active (images are served only through the login-gated /media route, which Cloudflare cannot scan). See docs/deployment.md.",
    );
  }

  // ---- vendors
  if (!set(env, "OPENAI_API_KEY")) vendor.push("OPENAI_API_KEY is not set: every uploaded image would be held for human review.");
  if (!set(env, "NIGHTMAIL_API_KEY")) vendor.push("NIGHTMAIL_API_KEY is not set: outbound email would only be printed to the log.");
  if (!set(env, "MAIL_FROM")) vendor.push('MAIL_FROM is not set (for example "The Project Network <hello@joinpn.com>", a sender on a verified Nightmail domain).');
  else if (!/^(?:[^<>@]*<[^<>@\s]+@[^<>@\s]+>|[^<>@\s]+@[^<>@\s]+)$/.test(env.MAIL_FROM!.trim())) {
    vendor.push('MAIL_FROM must be an address or "Name <address>" (for example "The Project Network <hello@joinpn.com>").');
  }
  if (!set(env, "SUPPORT_EMAIL")) warnings.push("SUPPORT_EMAIL is not set: suspended members are not told where to appeal.");

  // ---- optional verification providers
  const github = set(env, "GITHUB_CLIENT_ID") && set(env, "GITHUB_CLIENT_SECRET");
  const orcid = set(env, "ORCID_CLIENT_ID") && set(env, "ORCID_CLIENT_SECRET");
  if (set(env, "GITHUB_CLIENT_ID") !== set(env, "GITHUB_CLIENT_SECRET")) warnings.push("GitHub verification is half configured (needs GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET).");
  if (set(env, "ORCID_CLIENT_ID") !== set(env, "ORCID_CLIENT_SECRET")) warnings.push("ORCID verification is half configured (needs ORCID_CLIENT_ID and ORCID_CLIENT_SECRET).");
  info.push(`Verification providers: GitHub ${github ? "on" : "off"}, ORCID ${orcid ? "on" : "off"}, domain on.`);
  if (!github && !orcid) warnings.push("Only domain verification is available: GitHub and ORCID are not configured.");

  const push = checkPushEnv(env);
  if (push.state === "invalid") warnings.push(`Push notifications are off: ${push.problems.join(" ")}`);
  else if (push.state === "on") info.push("Push notifications: members can turn them on in Settings > Preferences.");
  else warnings.push("Push notifications are not configured (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT). See docs/deployment.md.");

  const agents = checkAgentEnv(env, { production: true });
  if (agents.state === "on") info.push("Builder agents: on (E2B sandboxes, the LLM proxy and the apps Worker are configured).");
  else if (agents.state === "off") info.push("Builder agents: off (no E2B_API_KEY, AGENT_PROXY_SECRET, LLM_PROXY_URL, APPS_WORKER_URL or APPS_DOMAIN). The build pages say they are not available yet.");
  else warnings.push(`Builder agents are off because the configuration is incomplete: ${agents.problems.join(" ")}`);

  return { errors, warnings, info };
}

export function formatReport(report: EnvReport): string {
  const lines = [`Production configuration is incomplete (${report.errors.length} problem${report.errors.length === 1 ? "" : "s"}):`];
  for (const e of report.errors) lines.push(`  - ${e}`);
  return lines.join("\n");
}

let checked = false;

/** Called once from instrumentation.ts on server start. No-op outside production runtime. Throws one readable error. */
export function assertRuntimeConfig(env: Env = process.env): void {
  if (!isProductionRuntime || checked) return;
  const report = validateEnv(env, onPreviewDeployment ? "preview" : "production");
  if (!onNetlifyDeployment) {
    report.warnings.push(
      "Not running on a Netlify deploy (PN_PRODUCTION=1): uploads are stored on local disk under .data/uploads, which must be persistent and backed up.",
    );
  }
  for (const line of report.info) console.info(`[startup] ${line}`);
  for (const w of report.warnings) console.warn(`[startup] warning: ${w}`);
  if (report.errors.length > 0) {
    const message = formatReport(report);
    console.error(`[startup] ${message}`);
    throw new Error(message);
  }
  checked = true;
}
