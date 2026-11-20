import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCsp, clerkFrontendApi, generateNonce } from "./csp";
import { THEME_SCRIPT } from "./theme-script";

const PK = `pk_test_${Buffer.from("artistic-owl-5888.clerk.accounts.dev$").toString("base64")}`;
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `))?.slice(name.length + 1).split(" ") ?? [];

describe("clerkFrontendApi", () => {
  it("decodes the Frontend API host from a publishable key", () => {
    expect(clerkFrontendApi(PK)).toBe("artistic-owl-5888.clerk.accounts.dev");
    expect(clerkFrontendApi(`pk_live_${Buffer.from("clerk.theprojectnet.com$").toString("base64")}`)).toBe("clerk.theprojectnet.com");
  });
  it("refuses anything that is not a plain host, so nothing can be injected into the header", () => {
    expect(clerkFrontendApi(undefined)).toBeNull();
    expect(clerkFrontendApi("nope")).toBeNull();
    expect(clerkFrontendApi(`pk_test_${Buffer.from("evil.com; script-src *$").toString("base64")}`)).toBeNull();
    expect(clerkFrontendApi(`pk_test_${Buffer.from("localhost$").toString("base64")}`)).toBeNull();
  });
});

describe("generateNonce", () => {
  it("is unique, base64 and 128 bits", () => {
    const a = generateNonce();
    expect(a).not.toBe(generateNonce());
    expect(Buffer.from(a, "base64")).toHaveLength(16);
  });
});

describe("buildCsp", () => {
  const nonce = "bm9uY2U=";
  const prod = buildCsp({ nonce, clerkPublishableKey: PK });

  it("locks the document down: no objects, no framing, same-origin base and forms", () => {
    expect(directive(prod, "default-src")).toEqual(["'self'"]);
    expect(directive(prod, "object-src")).toEqual(["'none'"]);
    expect(directive(prod, "base-uri")).toEqual(["'self'"]);
    expect(directive(prod, "form-action")).toEqual(["'self'"]);
    expect(directive(prod, "frame-ancestors")).toEqual(["'none'"]);
    expect(prod).toContain("upgrade-insecure-requests");
  });

  it("allows scripts by nonce with strict-dynamic, never unsafe-inline or unsafe-eval in production", () => {
    const script = directive(prod, "script-src");
    expect(script).toContain(`'nonce-${nonce}'`);
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(script).not.toContain("https:");
  });

  it("allows exactly the global-error theme script by hash", () => {
    const hash = `'sha256-${createHash("sha256").update(THEME_SCRIPT).digest("base64")}'`;
    expect(directive(prod, "script-src")).toContain(hash);
  });

  it("allows Clerk: its Frontend API, images, Turnstile, nothing else third party", () => {
    expect(directive(prod, "script-src")).toContain("https://artistic-owl-5888.clerk.accounts.dev");
    expect(directive(prod, "script-src")).toContain("https://challenges.cloudflare.com");
    expect(directive(prod, "connect-src")).toContain("https://artistic-owl-5888.clerk.accounts.dev");
    expect(directive(prod, "img-src")).toEqual(["'self'", "data:", "blob:", "https://img.clerk.com"]);
    expect(directive(prod, "frame-src")).toContain("https://challenges.cloudflare.com");
    expect(prod).not.toMatch(/stripe|google|maps/);
  });

  it("frames and loads images from the preview origins it is given, and nothing else", () => {
    const csp = buildCsp({ nonce, previewOrigins: ["https://*.e2b.app", "https://*.apps.example"] });
    expect(directive(csp, "frame-src")).toEqual(["'self'", "https://*.e2b.app", "https://*.apps.example"]);
    expect(directive(csp, "img-src")).toEqual(["'self'", "data:", "blob:", "https://*.e2b.app", "https://*.apps.example"]);
    expect(directive(csp, "script-src")).not.toContain("https://*.e2b.app");
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
  });

  it("without Clerk configured adds no third-party origins at all", () => {
    const bare = buildCsp({ nonce });
    expect(bare).not.toContain("clerk");
    expect(bare).not.toContain("cloudflare");
    expect(directive(bare, "img-src")).toEqual(["'self'", "data:", "blob:"]);
    expect(directive(bare, "connect-src")).toEqual(["'self'"]);
  });

  it("keeps inline styles (Clerk, shiki, KaTeX) but is explicit about it", () => {
    expect(directive(prod, "style-src")).toEqual(["'self'", "'unsafe-inline'"]);
  });

  it("serves fonts from the app itself", () => {
    expect(directive(prod, "font-src")).toEqual(["'self'"]);
  });

  it("in development allows eval and websockets for the dev server, and does not force https", () => {
    const dev = buildCsp({ nonce, dev: true, clerkPublishableKey: PK });
    expect(directive(dev, "script-src")).toContain("'unsafe-eval'");
    expect(directive(dev, "connect-src")).toContain("ws:");
    expect(dev).not.toContain("upgrade-insecure-requests");
  });

  it("allows the media origin for images only when one is configured", () => {
    const base = { nonce: "n", clerkPublishableKey: PK };
    expect(directive(buildCsp(base), "img-src")).not.toContain("https://media.joinpn.com");
    const csp = buildCsp({ ...base, mediaOrigin: "https://media.joinpn.com" });
    expect(directive(csp, "img-src")).toContain("https://media.joinpn.com");
    expect(directive(csp, "script-src")).not.toContain("https://media.joinpn.com");
    expect(directive(csp, "connect-src")).not.toContain("https://media.joinpn.com");
  });
});
