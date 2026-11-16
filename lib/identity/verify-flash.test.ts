import { describe, expect, it } from "vitest";
import { verifyFeedback } from "./oauth";
import { decodeVerifyFlash, encodeVerifyFlash } from "./verify-flash";

describe("verify flash cookie", () => {
  it("round-trips a connected account", () => {
    expect(encodeVerifyFlash({ verified: "orcid" })).toBe("ok.orcid");
    expect(decodeVerifyFlash("ok.orcid")).toEqual({ verified: "orcid" });
  });

  it("round-trips an error with and without a provider", () => {
    expect(encodeVerifyFlash({ error: "rejected", provider: "github" })).toBe("err.rejected.github");
    expect(decodeVerifyFlash("err.rejected.github")).toEqual({ verify_error: "rejected", provider: "github" });
    expect(encodeVerifyFlash({ error: "state" })).toBe("err.state.-");
    expect(decodeVerifyFlash("err.state.-")).toEqual({ verify_error: "state" });
  });

  it("ignores anything that is not one of ours", () => {
    for (const bad of [undefined, "", "ok", "ok.evil", "err.<script>.github", "err.", "x.orcid", "ok.orcid.extra".slice(0, 2)]) {
      expect(decodeVerifyFlash(bad)).toEqual({});
    }
    expect(decodeVerifyFlash("err.rejected.evil")).toEqual({ verify_error: "rejected" });
  });

  it("feeds the same messages the page shows", () => {
    expect(verifyFeedback(decodeVerifyFlash("ok.orcid"))?.message).toBe("ORCID is connected.");
    expect(verifyFeedback(decodeVerifyFlash("err.rejected.orcid"))?.code).toBe("V110");
    expect(verifyFeedback(decodeVerifyFlash("nonsense"))).toBeNull();
  });
});
