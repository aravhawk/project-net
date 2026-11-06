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
 * Development auth: a local cookie identity for building and testing without Clerk.
 * Hard-disabled whenever Clerk is configured or the app runs as a Vercel production deployment.
 */
export const devAuthEnabled =
  !clerkEnabled &&
  process.env.VERCEL_ENV !== "production" &&
  (process.env.NODE_ENV !== "production" || process.env.PN_ALLOW_DEV_AUTH === "1");

export const INVITE_SLOTS = 10;
export const INVITE_DAILY_LIMIT = 3;
export const INVITE_TTL_DAYS_BOUND = 14;
export const INVITE_TTL_DAYS_OPEN = 7;
export const FLAG_HIDE_THRESHOLD = 3;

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
export const sessionSecret = process.env.PN_SESSION_SECRET ?? "dev-only-insecure-secret-change-me";
