import { describe, expect, it } from "vitest";
import { checkName, nameMatches, nameTokens, normalizeName, textContainsName } from "./names";

describe("normalizeName", () => {
  it("is order, case, diacritic and punctuation insensitive", () => {
    expect(normalizeName("José Álvarez-Núñez")).toBe(normalizeName("nunez alvarez jose"));
    expect(normalizeName("O'Brien, Seán")).toBe(normalizeName("Sean OBrien"));
    expect(normalizeName("  Ada   LOVELACE ")).toBe("ada lovelace");
  });

  it("folds letters that NFKD leaves alone", () => {
    expect(nameTokens("Søren Łukasz Þór Straße")).toEqual(["soren", "lukasz", "thor", "strasse"]);
  });

  it("keeps script-specific letters and strips Latin diacritics, Vietnamese tones and harakat", () => {
    expect(normalizeName("Nguyễn Thị Bích")).toBe("bich nguyen thi");
    expect(normalizeName("مُحَمَّد")).toBe(normalizeName("محمد"));
    expect(normalizeName("अमित शर्मा")).toContain("अमित");
  });

  it("drops titles and suffixes", () => {
    expect(normalizeName("Dr. Ada Lovelace PhD")).toBe("ada lovelace");
    expect(normalizeName("Martin Luther King Jr.")).toBe("king luther martin");
  });
});

describe("nameMatches", () => {
  it("matches reordered and diacritic-free forms", () => {
    expect(nameMatches("Ada Lovelace", "Lovelace Ada")).toBe(true);
    expect(nameMatches("François Lefèvre", "Francois Lefevre")).toBe(true);
    expect(nameMatches("Þórður Sigurðsson", "Thordur Sigurdsson")).toBe(true);
    expect(nameMatches("Zoë Kravitz", "ZOE KRAVITZ")).toBe(true);
  });

  it("accepts a provider name that drops middle names (two or more tokens)", () => {
    expect(nameMatches("Ada Augusta King Lovelace", "Ada Lovelace")).toBe(true);
    expect(nameMatches("Gabriel José García Márquez", "Gabriel García Márquez")).toBe(true);
  });

  it("handles hyphens, apostrophes and spacing", () => {
    expect(nameMatches("Jean-Luc Picard", "Jean Luc Picard")).toBe(true);
    expect(nameMatches("Jean-Luc Picard", "JeanLuc Picard")).toBe(true);
    expect(nameMatches("Niamh O'Sullivan", "Niamh OSullivan")).toBe(true);
    expect(nameMatches("Niamh O'Sullivan", "Niamh O Sullivan")).toBe(true);
    expect(nameMatches("山田太郎", "山田 太郎")).toBe(true);
  });

  it("matches mononyms only by exact equality", () => {
    expect(nameMatches("Sukarno", "Sukarno")).toBe(true);
    expect(nameMatches("Sukarno", "sukarno")).toBe(true);
    expect(nameMatches("Sukarno Putra", "Sukarno")).toBe(false);
  });

  it("does not match single-token provider names or initials", () => {
    expect(nameMatches("Ada Lovelace", "ada")).toBe(false);
    expect(nameMatches("Ada Lovelace", "lovelace")).toBe(false);
    expect(nameMatches("Ada Lovelace", "A Lovelace")).toBe(false);
    expect(nameMatches("Ada Lovelace", "A L")).toBe(false);
    expect(nameMatches("Ada Lovelace", "alovelace")).toBe(false);
  });

  it("does not match different people or extra provider tokens", () => {
    expect(nameMatches("Ada Lovelace", "Charles Babbage")).toBe(false);
    expect(nameMatches("Ada Lovelace", "Ada Byron Lovelace")).toBe(false);
    expect(nameMatches("Ada Lovelace", "Ada Love")).toBe(false);
  });

  it("never matches empty provider names", () => {
    expect(nameMatches("Ada Lovelace", null)).toBe(false);
    expect(nameMatches("Ada Lovelace", undefined)).toBe(false);
    expect(nameMatches("Ada Lovelace", "   ")).toBe(false);
  });
});

describe("checkName", () => {
  it("returns match, mismatch, or no_provider_name and never rejects", () => {
    expect(checkName("Ada Lovelace", ["Lovelace, Ada"])).toEqual({ status: "match", providerName: "Lovelace, Ada" });
    expect(checkName("Ada Lovelace", ["Countess"])).toEqual({ status: "mismatch", providerNames: ["Countess"] });
    expect(checkName("Ada Lovelace", [null, "  "])).toEqual({ status: "no_provider_name" });
    expect(checkName("Ada Lovelace", [])).toEqual({ status: "no_provider_name" });
    expect(checkName("Ada Lovelace", ["Countess", "Ada Lovelace"])).toMatchObject({ status: "match" });
  });
});

describe("textContainsName", () => {
  it("finds a name on a page in either order, close together", () => {
    const page = "Home. About. Hi, I'm Ada Lovelace, a mathematician. Contact me.";
    expect(textContainsName(page, "Ada Lovelace")).toBe(true);
    expect(textContainsName("Lovelace, Ada is a programmer", "Ada Lovelace")).toBe(true);
    expect(textContainsName("Zoë Kravitz", "Zoe Kravitz")).toBe(true);
  });

  it("does not match scattered words or a different person", () => {
    const far = `Ada ${"word ".repeat(30)} Lovelace`;
    expect(textContainsName(far, "Ada Lovelace")).toBe(false);
    expect(textContainsName("Charles Babbage", "Ada Lovelace")).toBe(false);
    expect(textContainsName("", "Ada Lovelace")).toBe(false);
  });

  it("requires distinctive single-token names", () => {
    expect(textContainsName("Welcome to the site of Sukarno", "Sukarno")).toBe(true);
    expect(textContainsName("Hi, Li here", "Li")).toBe(false);
  });
});
