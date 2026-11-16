import { describe, expect, it } from "vitest";
import { emailProven, googleJoinSessionClaim, preProofCredentials, type CredentialUser } from "./identity";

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

describe("googleJoinSessionClaim", () => {
  const at = (id: string, createdAt: number) => ({ id, createdAt });

  it("lets the only session register", () => {
    expect(googleJoinSessionClaim("s1", [at("s1", 100)])).toEqual({ ok: true, revoke: [] });
  });

  it("lets the newest session register and ends the older ones, such as one opened from the link by someone else", () => {
    expect(googleJoinSessionClaim("owner", [at("link", 100), at("owner", 500), at("other", 200)])).toEqual({ ok: true, revoke: ["link", "other"] });
  });

  it("refuses an older session, a tie, an unknown session and no session", () => {
    expect(googleJoinSessionClaim("link", [at("link", 100), at("owner", 500)]).ok).toBe(false);
    expect(googleJoinSessionClaim("a", [at("a", 100), at("b", 100)]).ok).toBe(false);
    expect(googleJoinSessionClaim("gone", [at("a", 100)]).ok).toBe(false);
    expect(googleJoinSessionClaim(null, [at("a", 100)]).ok).toBe(false);
  });
});

describe("preProofCredentials", () => {
  const base: CredentialUser = {
    primaryEmailAddressId: "em_ada",
    emailAddresses: [{ id: "em_ada", emailAddress: "ada@example.org" }],
    phoneNumbers: [],
    externalAccounts: [{ id: "ea_google", ...google("ada@example.org") }],
    web3Wallets: [],
    enterpriseAccounts: [],
    passwordEnabled: false,
    twoFactorEnabled: false,
  };

  it("keeps an account that has only the invited address and its Google account", () => {
    expect(preProofCredentials(base)).toEqual({ emails: [], phones: [], externalAccounts: [], disableMfa: false, blocked: false });
  });

  it("removes what a session from the link could have added before the owner arrived", () => {
    const planted: CredentialUser = {
      ...base,
      emailAddresses: [...base.emailAddresses, { id: "em_eve", emailAddress: "eve@example.org" }],
      phoneNumbers: [{ id: "ph_eve" }],
      externalAccounts: [
        ...base.externalAccounts,
        { id: "ea_eve_google", ...google("eve@example.org") },
        { id: "ea_eve_github", provider: "oauth_github", emailAddress: "ada@example.org", verification: { status: "verified" } },
      ],
      twoFactorEnabled: true,
    };
    expect(preProofCredentials(planted)).toEqual({
      emails: ["em_eve"],
      phones: ["ph_eve"],
      externalAccounts: ["ea_eve_google", "ea_eve_github"],
      disableMfa: true,
      blocked: false,
    });
  });

  it("blocks what it cannot remove, or an account with no primary address", () => {
    expect(preProofCredentials({ ...base, passwordEnabled: true }).blocked).toBe(true);
    expect(preProofCredentials({ ...base, web3Wallets: [{}] }).blocked).toBe(true);
    expect(preProofCredentials({ ...base, enterpriseAccounts: [{}] }).blocked).toBe(true);
    expect(preProofCredentials({ ...base, primaryEmailAddressId: null }).blocked).toBe(true);
  });
});
