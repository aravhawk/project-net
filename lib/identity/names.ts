/**
 * Name consistency (SPEC §3.1). Compares the member's official name with the name reported by a verified
 * provider. A match auto-approves; anything else goes to a human review queue. This module never rejects.
 */

/** Letters NFKD does not decompose, folded to their common ASCII reading. */
const FOLD: Record<string, string> = {
  ß: "ss",
  ø: "o",
  œ: "oe",
  æ: "ae",
  đ: "d",
  ð: "d",
  þ: "th",
  ł: "l",
  ı: "i",
  ħ: "h",
  ŧ: "t",
};

/** Titles and suffixes that providers often include and legal names usually do not. */
const NOISE_TOKENS = new Set(["dr", "prof", "mr", "mrs", "ms", "mx", "jr", "sr", "ii", "iii", "iv", "phd", "md"]);

// Latin/Greek/Cyrillic diacritics (U+0300..036F and the extended blocks), Arabic harakat, Hebrew points.
// Script-specific vowel signs (Devanagari, Thai, ...) are part of the letters and are kept.
const COMBINING = /[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-ً︯-ٰٟ֑-ׇ]/g;
const APOSTROPHES = /['’ʼ‘`´]/g;

function fold(raw: string, apostropheJoins: boolean): string[] {
  let s = raw.normalize("NFKD").replace(COMBINING, "").toLowerCase();
  s = s.replace(/[ßøœæđðþłıħŧ]/g, (c) => FOLD[c] ?? c);
  s = s.replace(APOSTROPHES, apostropheJoins ? "" : " ");
  // Anything that is not a letter, number, or script mark becomes a separator (hyphens, dots, commas, brackets).
  s = s.replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
  return s.split(/\s+/).filter((t) => t && !NOISE_TOKENS.has(t));
}

/** Canonical comparison form: folded tokens, sorted, joined by a single space. */
export function normalizeName(name: string): string {
  return fold(name, true).sort().join(" ");
}

export function nameTokens(name: string): string[] {
  return fold(name, true);
}

function tokenViews(name: string): string[][] {
  const a = fold(name, true);
  const b = fold(name, false);
  return a.join(" ") === b.join(" ") ? [a] : [a, b];
}

function viewMatches(legal: string[], provider: string[]): boolean {
  if (legal.length === 0 || provider.length === 0) return false;
  // Exact equality, order-insensitive. Covers mononyms ("Sukarno" = "Sukarno").
  if ([...legal].sort().join(" ") === [...provider].sort().join(" ")) return true;
  // Same letters regardless of spacing/hyphenation ("Jean-Luc" = "JeanLuc", "山田 太郎" = "山田太郎").
  if (legal.join("") === provider.join("")) return true;
  // Provider shows a subset of the legal name (dropped middle names): needs two or more provider tokens.
  if (provider.length >= 2) {
    const pool = new Set(legal);
    // Initials are not evidence of a match: at least one provider token must be a full word,
    // and every provider token must be a whole legal token.
    return provider.some((t) => !/^[a-z]$/.test(t)) && provider.every((t) => pool.has(t));
  }
  return false;
}

/**
 * Does the provider's name plausibly refer to the same person as the legal name?
 * Order-insensitive, diacritic-insensitive, punctuation-insensitive. Single-token provider names
 * (that are not equal to the whole legal name) and initials never match; the caller then queues a review.
 */
export function nameMatches(legalName: string, providerName: string | null | undefined): boolean {
  if (!providerName || !providerName.trim()) return false;
  for (const legal of tokenViews(legalName)) {
    for (const provider of tokenViews(providerName)) {
      if (viewMatches(legal, provider)) return true;
    }
  }
  return false;
}

export type NameCheck =
  | { status: "match"; providerName: string }
  | { status: "mismatch"; providerNames: string[] }
  | { status: "no_provider_name" };

/** Check a legal name against every name a member's verifications report. */
export function checkName(legalName: string, providerNames: Array<string | null | undefined>): NameCheck {
  const names = providerNames.filter((n): n is string => Boolean(n && n.trim()));
  if (names.length === 0) return { status: "no_provider_name" };
  const hit = names.find((n) => nameMatches(legalName, n));
  return hit ? { status: "match", providerName: hit } : { status: "mismatch", providerNames: names };
}

/**
 * Does `text` (a web page's visible text) show the legal name? Used for domain verification: all name tokens
 * must appear as whole words close together, in any order ("Ada Lovelace" or "Lovelace, Ada").
 */
export function textContainsName(text: string, legalName: string): boolean {
  const need = nameTokens(legalName);
  if (need.length === 0) return false;
  const words = fold(text, true);
  if (words.length === 0) return false;
  if (need.length === 1) {
    // A single-token name must stand alone and be reasonably distinctive.
    return need[0].length >= 4 && words.includes(need[0]);
  }
  const wanted = new Set(need);
  const window = need.length + 3;
  const counts = new Map<string, number>();
  let have = 0;
  for (let i = 0; i < words.length; i++) {
    const add = words[i];
    if (wanted.has(add)) {
      const c = counts.get(add) ?? 0;
      counts.set(add, c + 1);
      if (c === 0) have++;
    }
    if (i >= window) {
      const drop = words[i - window];
      if (wanted.has(drop)) {
        const c = (counts.get(drop) ?? 1) - 1;
        counts.set(drop, c);
        if (c === 0) have--;
      }
    }
    if (have === wanted.size) return true;
  }
  return false;
}
