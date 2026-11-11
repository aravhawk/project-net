/**
 * Runtime configuration flags. Server-only values must not be imported into client components
 * (use NEXT_PUBLIC_* there).
 */

export const APP_NAME = "The Project Network";
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

/** Clerk is the production auth provider. Enabled when both keys are present. */
export const clerkEnabled = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);

/**
 * A Vercel production or preview deployment: the only places real members' data can live. `vercel dev` reports
 * VERCEL_ENV=development and is treated as local.
 */
export const onVercelDeployment = process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview";

/**
 * "Production runtime": a production build running on Vercel, or anywhere with PN_PRODUCTION=1. Local `next build` and
 * `next start` (and CI builds without secrets) are NOT production runtime, so they keep working without the full set
 * of secrets. In production runtime the app refuses to start on a misconfiguration (lib/startup.ts) and never falls
 * back to the local PGlite database (lib/db/core.ts).
 */
export const isProductionRuntime =
  process.env.NODE_ENV === "production" && (onVercelDeployment || process.env.PN_PRODUCTION === "1");

/**
 * Development auth: a local cookie identity for building and testing without Clerk.
 * Hard-disabled whenever Clerk is configured, on any Vercel deployment (production or preview), and in a production
 * build with a DATABASE_URL (a real database must never sit behind a forgeable local sign-in). In a local production
 * build it additionally needs PN_ALLOW_DEV_AUTH=1.
 */
export const devAuthEnabled =
  !clerkEnabled &&
  !isProductionRuntime &&
  !onVercelDeployment &&
  (process.env.NODE_ENV !== "production" || (process.env.PN_ALLOW_DEV_AUTH === "1" && !process.env.DATABASE_URL));

export const INVITE_SLOTS = 10;
export const INVITE_DAILY_LIMIT = 3;
export const INVITE_TTL_DAYS_BOUND = 14;
export const INVITE_TTL_DAYS_OPEN = 7;
export const FLAG_HIDE_THRESHOLD = 3;
/** Days an account stays recoverable after the member asks to delete it (SPEC §7.3, §9). */
export const ACCOUNT_DELETION_GRACE_DAYS = 30;

export const github = {
  clientId: process.env.GITHUB_CLIENT_ID,
  clientSecret: process.env.GITHUB_CLIENT_SECRET,
  get enabled() {
    return Boolean(this.clientId && this.clientSecret);
  },
};

export const orcid = {
  clientId: process.env.ORCID_CLIENT_ID,
  clientSecret: process.env.ORCID_CLIENT_SECRET,
  baseUrl: process.env.ORCID_BASE_URL ?? "https://orcid.org",
  get enabled() {
    return Boolean(this.clientId && this.clientSecret);
  },
};

export const openaiApiKey = process.env.OPENAI_API_KEY;
export const resendApiKey = process.env.RESEND_API_KEY;
export const mailFrom = process.env.MAIL_FROM ?? "The Project Network <hello@theprojectz.net>";
export const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
export const cronSecret = process.env.CRON_SECRET;
export const clerkWebhookSecret = process.env.CLERK_WEBHOOK_SIGNING_SECRET;

export const DEV_SESSION_SECRET = "dev-only-insecure-secret-change-me";

/**
 * Secret for every signed cookie and keyed hash (development sign-in, OAuth state, throttle keys).
 * In production runtime a missing, default or short secret throws instead of silently signing with a public value.
 */
export function getSessionSecret(): string {
  const secret = process.env.PN_SESSION_SECRET;
  if (isProductionRuntime && (!secret || secret === DEV_SESSION_SECRET || secret.length < 32)) {
    throw new Error("PN_SESSION_SECRET must be set to a random value of at least 32 characters in production.");
  }
  return secret || DEV_SESSION_SECRET;
}
