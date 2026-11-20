import { describe, expect, it } from "vitest";
import { RESERVED_SLUGS as appReserved } from "../../../lib/agents/app-slug";
import { isAppSlug, isArtifactSlug, RESERVED_SLUGS } from "./slug";

describe("isAppSlug", () => {
  it.each(["abc", "my-app", "a1b", "0day", "x".repeat(39), "ship-it-2", "study-7c0b25a8111142228333444455556666"])("accepts %s", (slug) => {
    expect(isAppSlug(slug)).toBe(true);
  });

  it.each(["", "ab", "x".repeat(40), "-abc", "abc-", "My-App", "my_app", "my.app", "my app", "ab/c", "../a", "é-app", "xn--abc", "a--b", "lk-abc", "lk-7c0b25a8111142228333444455556666"])(
    "refuses %j",
    (slug) => {
      expect(isAppSlug(slug)).toBe(false);
    },
  );

  it("refuses every reserved word, including the ones the protocol names", () => {
    for (const word of ["_deploy", "www", "api", "admin", "send"]) expect(RESERVED_SLUGS.has(word)).toBe(true);
    for (const word of RESERVED_SLUGS) expect(isAppSlug(word)).toBe(false);
  });

  it("uses the very list the app validates with", () => {
    expect(RESERVED_SLUGS).toBe(appReserved);
  });
});

describe("isArtifactSlug", () => {
  it("accepts only Launch Kit's lk- addresses, so artifacts and apps never share a name", () => {
    expect(isArtifactSlug("lk-7c0b25a8111142228333444455556666")).toBe(true);
    for (const slug of ["study-timer", "send", "lk-", "LK-abc", "lk-abc-", "lk--abc"]) expect(isArtifactSlug(slug)).toBe(false);
    for (const slug of ["lk-7c0b25a8111142228333444455556666", "lk-abc"]) expect(isAppSlug(slug)).toBe(false);
  });
});
