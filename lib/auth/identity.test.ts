import { describe, expect, it } from "vitest";
import { emailProven } from "./identity";

const google = (emailAddress: string, status = "verified") => ({ provider: "oauth_google", emailAddress, verification: { status } });

describe("emailProven", () => {
  it("trusts addresses that were reached by an emailed link", () => {
    expect(emailProven({ publicMetadata: { joinVia: "email" } }, "ada@example.org")).toBe(true);
    expect(emailProven({ publicMetadata: {} }, "ada@example.org")).toBe(true);
  });

  it("needs a verified Google account for the same address when the link went to the browser", () => {
    const meta = { joinVia: "google" };
    expect(emailProven({ publicMetadata: meta }, "ada@example.org")).toBe(false);
    expect(emailProven({ publicMetadata: meta, externalAccounts: [] }, "ada@example.org")).toBe(false);
    expect(emailProven({ publicMetadata: meta, externalAccounts: [google("ada@example.org")] }, "ada@example.org")).toBe(true);
    expect(emailProven({ publicMetadata: meta, externalAccounts: [google("ADA@example.org ")] }, "ada@example.org")).toBe(true);
  });

  it("refuses another address, an unverified account, or another provider", () => {
    const meta = { joinVia: "google" };
    expect(emailProven({ publicMetadata: meta, externalAccounts: [google("eve@example.org")] }, "ada@example.org")).toBe(false);
    expect(emailProven({ publicMetadata: meta, externalAccounts: [google("ada@example.org", "unverified")] }, "ada@example.org")).toBe(false);
    expect(
      emailProven({ publicMetadata: meta, externalAccounts: [{ provider: "oauth_github", emailAddress: "ada@example.org", verification: { status: "verified" } }] }, "ada@example.org"),
    ).toBe(false);
  });
});
