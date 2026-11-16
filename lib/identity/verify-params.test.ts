import { describe, expect, it } from "vitest";
import { withoutVerifyParams } from "./verify-params";

describe("withoutVerifyParams", () => {
  it("drops the connected note", () => {
    expect(withoutVerifyParams("/settings/identity?verified=orcid")).toBe("/settings/identity");
  });

  it("drops an error note with its provider", () => {
    expect(withoutVerifyParams("/settings/identity?verify_error=rejected&provider=orcid")).toBe("/settings/identity");
  });

  it("keeps anything else in the query and the hash", () => {
    expect(withoutVerifyParams("/onboarding?step=spaces&verified=github#top")).toBe("/onboarding?step=spaces#top");
  });

  it("works on a full address and leaves a clean one alone", () => {
    expect(withoutVerifyParams("https://theprojectnet.com/settings/identity?verified=github")).toBe("/settings/identity");
    expect(withoutVerifyParams("/settings/identity")).toBe("/settings/identity");
  });
});
