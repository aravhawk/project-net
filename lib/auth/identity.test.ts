import { describe, expect, it } from "vitest";
import { emailProven, googleJoinDecision, preProofCredentials, type CredentialUser } from "./identity";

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

describe("googleJoinDecision", () => {
  const at = (id: string, createdAt: number, status = "active") => ({ id, status, createdAt });

  it("lets the only session the account ever had register", () => {
    expect(googleJoinDecision("s1", [at("s1", 100)], null)).toBe("register");
  });

  it("seals when any other session exists or existed, whichever is newer", () => {
    // Someone opened the link (link), the owner signed in later (owner), then the first person signed in again (again).
    const sessions = [at("link", 100, "ended"), at("owner", 500), at("again", 900)];
    expect(googleJoinDecision("again", sessions, null)).toBe("seal");
    expect(googleJoinDecision("owner", sessions, null)).toBe("seal");
    expect(googleJoinDecision("owner", [at("owner", 500), at("other", 100, "revoked")], null)).toBe("seal");
  });

  it("after a seal, lets only a session that started later register", () => {
    const sessions = [at("link", 100, "revoked"), at("owner", 500, "revoked"), at("fresh", 1500)];
    expect(googleJoinDecision("fresh", sessions, 1000)).toBe("register");
    expect(googleJoinDecision("owner", sessions, 1000)).toBe("seal");
  });

  it("seals for an unknown session or none", () => {
    expect(googleJoinDecision("gone", [at("a", 100)], null)).toBe("seal");
    expect(googleJoinDecision(null, [at("a", 100)], null)).toBe("seal");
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
