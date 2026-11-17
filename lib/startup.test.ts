import { describe, expect, it } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { formatReport, validateEnv } from "./startup";

const vapid = generateVAPIDKeys();

const good = {
  DATABASE_URL: "postgres://user:pw@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=require",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_abc",
  CLERK_SECRET_KEY: "sk_live_abc",
  CLERK_WEBHOOK_SIGNING_SECRET: "whsec_x",
  PN_SESSION_SECRET: "x".repeat(40),
  CRON_SECRET: "c".repeat(24),
  NEXT_PUBLIC_APP_URL: "https://theprojectnet.com",
  MEDIA_BASE_URL: "https://media.joinpn.com",
  CLOUDFLARE_ZONE_ID: "zone",
  CLOUDFLARE_API_TOKEN: "token",
  OPENAI_API_KEY: "sk-openai",
  RESEND_API_KEY: "re_x",
  MAIL_FROM: "The Project Network <hello@joinpn.com>",
  SUPPORT_EMAIL: "support@joinpn.com",
  GITHUB_CLIENT_ID: "gh",
  GITHUB_CLIENT_SECRET: "ghs",
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: "mailto:support@joinpn.com",
};

describe("validateEnv", () => {
  it("requires complete SES configuration when SES is selected", () => {
    const missing = validateEnv({ ...good, MAIL_PROVIDER: "ses" });
    expect(missing.errors.join(" ")).toContain("SES_REGION");
    expect(missing.errors.join(" ")).toContain("SES_ACCESS_KEY_ID");
    expect(missing.errors.join(" ")).toContain("SES_SECRET_ACCESS_KEY");
    const configured = validateEnv({ ...good, RESEND_API_KEY: "", MAIL_PROVIDER: "ses", SES_REGION: "us-east-2", SES_ACCESS_KEY_ID: "example", SES_SECRET_ACCESS_KEY: "example" });
    expect(configured.errors).toEqual([]);
  });
  it("accepts a complete production environment", () => {
    const r = validateEnv(good);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.info.join(" ")).toContain("GitHub on, ORCID off");
  });

  it("reports push notifications, and warns without failing when they are off or half configured", () => {
    expect(validateEnv(good).info.join(" ")).toContain("Push notifications: members can turn them on");
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { VAPID_PUBLIC_KEY: _p, VAPID_PRIVATE_KEY: _k, VAPID_SUBJECT: _s, ...off } = good;
    const none = validateEnv(off);
    expect(none.errors).toEqual([]);
    expect(none.warnings.join(" ")).toContain("Push notifications are not configured");
    const half = validateEnv({ ...off, VAPID_PUBLIC_KEY: vapid.publicKey });
    expect(half.errors).toEqual([]);
    expect(half.warnings.join(" ")).toContain("VAPID_PRIVATE_KEY is not set");
  });

  it("reports short invitation links when set, and warns (without failing) when the value is unusable", () => {
    const on = validateEnv({ ...good, INVITE_LINK_BASE_URL: "https://joinpn.com" });
    expect(on.errors).toEqual([]);
    expect(on.warnings).toEqual([]);
    expect(on.info.join(" ")).toContain("Invitation links: https://joinpn.com/<code>");

    const bad = validateEnv({ ...good, INVITE_LINK_BASE_URL: "joinpn.com/join" });
    expect(bad.errors).toEqual([]);
    expect(bad.warnings.join(" ")).toContain("INVITE_LINK_BASE_URL is ignored");

    expect(validateEnv(good).info.join(" ")).not.toContain("Invitation links");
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
      "RESEND_API_KEY",
      "MAIL_FROM",
    ]) {
      expect(text, name).toContain(name);
    }
    expect(r.errors.length).toBeGreaterThanOrEqual(9);
  });

  it("rejects the default or a short session secret, and short cron secrets", () => {
    expect(validateEnv({ ...good, PN_SESSION_SECRET: "dev-only-insecure-secret-change-me" }).errors.join()).toContain("development default");
    expect(validateEnv({ ...good, PN_SESSION_SECRET: "short" }).errors.join()).toContain("too short");
    expect(validateEnv({ ...good, CRON_SECRET: "abc" }).errors.join()).toContain("CRON_SECRET is too short");
  });

  it("requires an https, non-local app URL", () => {
    expect(validateEnv({ ...good, NEXT_PUBLIC_APP_URL: "http://theprojectnet.com" }).errors.join()).toContain("https");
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
    const { OPENAI_API_KEY: _o, RESEND_API_KEY: _r, MAIL_FROM: _m, ...rest } = good;
    expect(validateEnv(rest, "production").errors.length).toBe(3);
    const preview = validateEnv(rest, "preview");
    expect(preview.errors).toEqual([]);
    expect(preview.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it("reports a half configured verification provider and no providers at all", () => {
    const r = validateEnv({ ...good, GITHUB_CLIENT_SECRET: "", ORCID_CLIENT_ID: "x" });
    expect(r.warnings.join(" ")).toContain("GitHub verification is half configured");
    expect(r.warnings.join(" ")).toContain("ORCID verification is half configured");
    expect(r.warnings.join(" ")).toContain("Only domain verification");
  });

  describe("media host", () => {
    it("accepts an https media hostname that differs from the app hostname", () => {
      expect(validateEnv(good).errors).toEqual([]);
    });

    it("rejects http, a path, localhost, garbage and the app's own hostname", () => {
      const errors = (MEDIA_BASE_URL: string) => validateEnv({ ...good, MEDIA_BASE_URL }).errors.join(" ");
      expect(errors("http://media.joinpn.com")).toContain("https://");
      expect(errors("https://media.joinpn.com/images")).toContain("origin");
      expect(errors("https://media.localhost")).toContain("localhost");
      expect(errors("not a url")).toContain("valid URL");
      expect(errors("https://theprojectnet.com")).toContain("different hostname");
      expect(errors("https://THEPROJECTNET.com")).toContain("different hostname");
    });

    it("warns in production, but not on a preview, when it is not set: Cloudflare scanning is not active", () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { MEDIA_BASE_URL: _m, ...rest } = good;
      const prod = validateEnv(rest, "production");
      expect(prod.errors).toEqual([]);
      expect(prod.warnings.join(" ")).toContain("CSAM scanning via Cloudflare is not active");
      expect(validateEnv(rest, "preview").warnings.join(" ")).not.toContain("CSAM");
    });

    it("warns when set without purge credentials, or with only one of them", () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { CLOUDFLARE_ZONE_ID: _z, CLOUDFLARE_API_TOKEN: _t, ...none } = good;
      const without = validateEnv(none);
      expect(without.errors).toEqual([]);
      expect(without.warnings.join(" ")).toContain("up to 12 hours");
      const half = validateEnv({ ...none, CLOUDFLARE_ZONE_ID: "zone" });
      expect(half.warnings.join(" ")).toContain("half configured");
    });
  });
});
