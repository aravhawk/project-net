import { describe, expect, it } from "vitest";
import { formatReport, validateEnv } from "./startup";

const good = {
  DATABASE_URL: "postgres://user:pw@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=require",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_abc",
  CLERK_SECRET_KEY: "sk_live_abc",
  CLERK_WEBHOOK_SIGNING_SECRET: "whsec_x",
  PN_SESSION_SECRET: "x".repeat(40),
  CRON_SECRET: "c".repeat(24),
  NEXT_PUBLIC_APP_URL: "https://theprojectz.net",
  OPENAI_API_KEY: "sk-openai",
  BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_x",
  RESEND_API_KEY: "re_x",
  MAIL_FROM: "The Project Network <hello@theprojectz.net>",
  SUPPORT_EMAIL: "support@theprojectz.net",
  GITHUB_CLIENT_ID: "gh",
  GITHUB_CLIENT_SECRET: "ghs",
};

describe("validateEnv", () => {
  it("accepts a complete production environment", () => {
    const r = validateEnv(good);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.info.join(" ")).toContain("GitHub on, ORCID off");
  });

  it("lists everything that is missing in one report", () => {
    const r = validateEnv({});
    const text = formatReport(r);
    for (const name of [
      "DATABASE_URL",
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
      "CLERK_SECRET_KEY",
      "PN_SESSION_SECRET",
      "CRON_SECRET",
      "NEXT_PUBLIC_APP_URL",
      "OPENAI_API_KEY",
      "BLOB_READ_WRITE_TOKEN",
      "RESEND_API_KEY",
      "MAIL_FROM",
    ]) {
      expect(text, name).toContain(name);
    }
    expect(r.errors.length).toBeGreaterThanOrEqual(10);
  });

  it("rejects the default or a short session secret, and short cron secrets", () => {
    expect(validateEnv({ ...good, PN_SESSION_SECRET: "dev-only-insecure-secret-change-me" }).errors.join()).toContain("development default");
    expect(validateEnv({ ...good, PN_SESSION_SECRET: "short" }).errors.join()).toContain("too short");
    expect(validateEnv({ ...good, CRON_SECRET: "abc" }).errors.join()).toContain("CRON_SECRET is too short");
  });

  it("requires an https, non-local app URL", () => {
    expect(validateEnv({ ...good, NEXT_PUBLIC_APP_URL: "http://theprojectz.net" }).errors.join()).toContain("https");
    expect(validateEnv({ ...good, NEXT_PUBLIC_APP_URL: "https://localhost:3000" }).errors.join()).toContain("localhost");
    expect(validateEnv({ ...good, NEXT_PUBLIC_APP_URL: "not a url" }).errors.join()).toContain("valid URL");
  });

  it("forbids the development sign-in flag and mismatched Clerk instances", () => {
    expect(validateEnv({ ...good, PN_ALLOW_DEV_AUTH: "1" }).errors.join()).toContain("PN_ALLOW_DEV_AUTH");
    expect(validateEnv({ ...good, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_abc" }).errors.join()).toContain("different instances");
    expect(validateEnv({ ...good, DATABASE_URL: "mysql://x" }).errors.join()).toContain("postgres://");
  });

  it("warns, but does not fail, for a development Clerk instance or a missing webhook secret", () => {
    const r = validateEnv({ ...good, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_abc", CLERK_SECRET_KEY: "sk_test_abc", CLERK_WEBHOOK_SIGNING_SECRET: "" });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(" ")).toContain("pk_test_");
    expect(r.warnings.join(" ")).toContain("CLERK_WEBHOOK_SIGNING_SECRET");
  });

  it("treats vendor keys as warnings on a preview deployment", () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { OPENAI_API_KEY: _o, RESEND_API_KEY: _r, BLOB_READ_WRITE_TOKEN: _b, MAIL_FROM: _m, ...rest } = good;
    expect(validateEnv(rest, "production").errors.length).toBe(4);
    const preview = validateEnv(rest, "preview");
    expect(preview.errors).toEqual([]);
    expect(preview.warnings.length).toBeGreaterThanOrEqual(4);
  });

  it("reports a half configured verification provider and no providers at all", () => {
    const r = validateEnv({ ...good, GITHUB_CLIENT_SECRET: "", ORCID_CLIENT_ID: "x" });
    expect(r.warnings.join(" ")).toContain("GitHub verification is half configured");
    expect(r.warnings.join(" ")).toContain("ORCID verification is half configured");
    expect(r.warnings.join(" ")).toContain("Only domain verification");
  });
});
