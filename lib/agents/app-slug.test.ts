import { describe, expect, it } from "vitest";
import { isArtifactSlug, RESERVED_SLUGS, slugify, slugProblem } from "./app-slug";
import { launchKitSlug } from "./runner-launch";

/**
 * The labels of the DNS records in the joinpn.com zone (Cloudflare) as of 2026-11-20, apex and underscore labels aside.
 * Add a label here, and to RESERVED_SLUGS, in the same change as any new record in the zone.
 */
const JOINPN_ZONE_LABELS = ["send", "www", "media"];

describe("slugify", () => {
  it.each([
    ["Study Timer", "study-timer"],
    ["  A habit tracker for my robotics team  ", "a-habit-tracker-for-my-robotics-team"],
    ["Café planner", "cafe-planner"],
    ["Me & my --- dog!!", "me-my-dog"],
    ["", ""],
    ["☕", ""],
  ])("turns %j into %j", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });

  it("cuts at 39 characters without leaving a trailing hyphen", () => {
    const slug = slugify("the quick brown fox jumps over the lazy dog again and again");
    expect(slug.length).toBeLessThanOrEqual(39);
    expect(slug.endsWith("-")).toBe(false);
    expect(slugify("a".repeat(38) + " bc")).toBe("a".repeat(38));
  });
});

describe("slugProblem", () => {
  it.each(["abc", "my-app", "0day", "x".repeat(39), "ship-it-2"])("accepts %s", (slug) => expect(slugProblem(slug)).toBeNull());

  it.each([
    ["", "short"],
    ["ab", "short"],
    ["x".repeat(40), "long"],
    ["-abc", "invalid"],
    ["abc-", "invalid"],
    ["My-App", "invalid"],
    ["my_app", "invalid"],
    ["a--b", "invalid"],
    ["xn--abc", "invalid"],
    ["send", "reserved"],
    ["www", "reserved"],
    ["lk-abc", "reserved"],
  ])("refuses %j as %s", (slug, problem) => expect(slugProblem(slug)).toBe(problem));
});

describe("RESERVED_SLUGS", () => {
  it("holds every label of the joinpn.com zone, so a member app can never shadow a record of ours", () => {
    for (const label of JOINPN_ZONE_LABELS) expect(RESERVED_SLUGS.has(label), label).toBe(true);
  });

  it("holds the mail and sign-in names we expect to use", () => {
    for (const label of ["send", "www", "clerk", "accounts", "mail", "em", "links", "track", "ses", "bounce", "api", "admin"]) expect(RESERVED_SLUGS.has(label), label).toBe(true);
  });

  it("is all lowercase, so the check on a slug cannot be sidestepped by case", () => {
    for (const label of RESERVED_SLUGS) expect(label).toBe(label.toLowerCase());
  });
});

describe("the Launch Kit namespace", () => {
  it("is closed to readable slugs and open to nothing else", () => {
    const artifact = launchKitSlug("7c0b25a8-1111-4222-8333-444455556666");
    expect(isArtifactSlug(artifact)).toBe(true);
    expect(slugProblem(artifact)).toBe("reserved");
    expect(slugProblem(slugify("lk Launch"))).toBe("reserved");
  });
});
