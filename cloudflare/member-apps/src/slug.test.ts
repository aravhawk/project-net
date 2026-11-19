import { describe, expect, it } from "vitest";
import { isValidSlug, RESERVED_SLUGS } from "./slug";

describe("isValidSlug", () => {
  it.each(["abc", "my-app", "a1b", "0day", "x".repeat(39), "ship-it-2"])("accepts %s", (slug) => {
    expect(isValidSlug(slug)).toBe(true);
  });

  it.each(["", "ab", "x".repeat(40), "-abc", "abc-", "My-App", "my_app", "my.app", "my app", "ab/c", "../a", "é-app", "xn--abc"])("refuses %j", (slug) => {
    expect(isValidSlug(slug)).toBe(false);
  });

  it("refuses every reserved word, including the ones the protocol names", () => {
    for (const word of ["_deploy", "www", "api", "admin"]) expect(RESERVED_SLUGS.has(word)).toBe(true);
    for (const word of RESERVED_SLUGS) expect(isValidSlug(word)).toBe(false);
  });
});
