import { describe, expect, it } from "vitest";
import {
  handleSkeleton,
  isMixedScript,
  normalizeHandle,
  screenHandle,
  screenName,
  screenText,
} from "./screening";
import { REAL_NAMES } from "./real-names.fixture";

describe("real name corpus", () => {
  it("covers at least 60 names", () => {
    expect(REAL_NAMES.length).toBeGreaterThanOrEqual(60);
  });

  it.each(REAL_NAMES)("never rejects or flags %s", (name) => {
    expect(screenName(name)).toEqual({ review: false });
    expect(screenText(name).severity).toBe("clean");
  });

  it("covers many scripts", () => {
    const scripts = ["Han", "Hiragana", "Katakana", "Hangul", "Arabic", "Hebrew", "Cyrillic", "Greek", "Devanagari", "Thai", "Bengali", "Tamil", "Telugu"];
    for (const s of scripts) {
      const re = new RegExp(`\\p{Script=${s}}`, "u");
      expect(REAL_NAMES.some((n) => re.test(n)), s).toBe(true);
    }
  });

  it("never rejects a name even when it looks abusive: at most a review", () => {
    const r = screenName("Fucking Shithead");
    expect(r).toEqual({ review: true });
    expect(Object.keys(r)).toEqual(["review"]);
  });
});

describe("screenText tiers", () => {
  it("passes ordinary and technical text", () => {
    for (const t of [
      "A study of Scunthorpe and Penistone",
      "Classic assassin game written in Rust",
      "Analysis of class assignments",
      "Dickinson College, Essex and Sussex",
      "orbit chill",
      "The peacock and the cocktail",
      "Анна Каренина",
    ]) {
      expect(screenText(t).severity, t).toBe("clean");
    }
  });

  it("sends ambiguous or merely rude wording to review, not a block", () => {
    for (const t of ["What the fuck", "sex differences in zebrafish", "The cock crowed", "dicks and tits", "dickhead"]) {
      expect(screenText(t).severity, t).toBe("review");
    }
  });

  it("marks slurs severe, including evasions", () => {
    for (const t of ["you nigger", "n1gger", "n!gger", "niggerrr", "f a g g o t", "faggot", "c u n t", "cvnt", "retard"]) {
      expect(screenText(t).severity, t).toBe("severe");
    }
  });

  it("catches leetspeak, repeated letters, separators and look-alike letters as at least review", () => {
    for (const t of ["sh!t", "$hit", "5h1t", "fuuuuuuck", "f u c k you", "f.u.c.k", "f*ck", "ʃṳ𝒸𝗄", "fуck"]) {
      expect(screenText(t).severity, t).not.toBe("clean");
    }
  });

  it("does not combine ordinary neighbouring words into a match", () => {
    expect(screenText("orbit chill with grass and sand").severity).toBe("clean");
    expect(screenText("a bit chilly, but fine").severity).toBe("clean");
  });

  it("detects mixed Latin and Cyrillic words", () => {
    expect(isMixedScript("pаypal")).toBe(true); // Cyrillic а
    expect(isMixedScript("paypal")).toBe(false);
    expect(isMixedScript("Дмитрий")).toBe(false);
    expect(screenText("pаypal").severity).toBe("review");
  });
});

describe("screenHandle", () => {
  it("accepts ordinary handles, including Scunthorpe-style words", () => {
    for (const h of ["ada_lovelace", "grace", "dickinson", "scunthorpe", "penistone", "hancock", "cockburn", "assassin", "classic", "fukushima", "john_cumming", "titan", "analytics", "bass_player", "x7k2m", "pornthip"]) {
      expect(screenHandle(h), h).toMatchObject({ ok: true });
    }
  });

  it("enforces the format", () => {
    for (const h of ["ab", "a".repeat(25), "has space", "dot.dot", "_lead", "trail_", "dou__ble", "12345", "émile", ""]) {
      expect(screenHandle(h), h).toEqual({ ok: false, reason: "format" });
    }
    expect(screenHandle("a".repeat(24))).toMatchObject({ ok: true });
  });

  it("lowercases input", () => {
    expect(screenHandle("Ada_Lovelace")).toMatchObject({ ok: true });
    expect(normalizeHandle("  @Ada_Lovelace ")).toBe("ada_lovelace");
  });

  it("rejects reserved names, route names, and look-alikes", () => {
    for (const h of [
      "admin", "founder", "support", "mod", "moderator", "staff", "root", "system", "api", "invites", "settings",
      "help", "about", "official", "theprojectnetwork", "home", "spaces", "onboarding", "notifications",
      "adm1n", "admln", "rnoderator", "suppport", "supp0rt", "f0under", "adm_in", "ada_admin", "official_ada", "admin2",
    ]) {
      expect(screenHandle(h), h).toEqual({ ok: false, reason: "reserved" });
    }
  });

  it("rejects obfuscated abusive handles neutrally", () => {
    for (const h of [
      "fuck", "f_u_c_k", "fvck_you", "sh1t", "sh1thead", "n1gger", "nigg3r_king", "b1tch", "bitches", "fuuuuck",
      "xx_fuck_xx", "thefuckingking", "fuck123", "dickhead", "a55hole", "ass_hole", "cunt", "c_u_n_t", "cvnt",
      "whore", "slutty_girl", "p0rn", "porn_star", "retard", "hitler", "adolf_hitler", "nazi", "faggot", "f4ggot",
      "motherfucker", "m0therfucker", "f_a_g", "s_h_i_t",
    ]) {
      expect(screenHandle(h), h).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  it("allowlisted tokens never trigger", () => {
    expect(screenHandle("dick")).toMatchObject({ ok: true });
    expect(screenHandle("lars_lund")).toMatchObject({ ok: true });
    expect(screenHandle("fuk")).toMatchObject({ ok: true });
  });

  it("asks for review rather than refusing ambiguous embedded terms", () => {
    expect(screenHandle("cumshot")).toEqual({ ok: true, review: true });
  });
});

describe("handleSkeleton", () => {
  it("makes look-alikes equal", () => {
    expect(handleSkeleton("rnoderator")).toBe(handleSkeleton("moderator"));
    expect(handleSkeleton("ada_l0velace")).toBe(handleSkeleton("adalovelace"));
    expect(handleSkeleton("ada1ovelace")).toBe(handleSkeleton("adalovelace"));
    expect(handleSkeleton("grace")).not.toBe(handleSkeleton("graci"));
  });
});
