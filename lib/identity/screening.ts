import {
  DataSet,
  RegExpMatcher,
  englishDataset,
  englishRecommendedBlacklistMatcherTransformers,
  englishRecommendedWhitelistMatcherTransformers,
  pattern,
  skipNonAlphabeticTransformer,
} from "obscenity";
import {
  ALLOWED_PREFIXES,
  ALLOWED_TOKENS,
  HATE_TERMS,
  RESERVED_HANDLES,
  RESERVED_PARTS,
  STRONG_TERMS,
  WORD_SUFFIXES,
} from "./screening-data";

/**
 * Name, handle and text screening (SPEC §5.1).
 *
 * Principles:
 *  - Token boundaries, never raw substring matching. A profane string embedded in a longer word (Dickinson,
 *    Penistone, Fukushima) is at most ambiguous and queues a human review; only a whole-token hit, or a
 *    short list of terms that are never innocent inside a longer word, is severe.
 *  - Allowlisted names and places never trigger.
 *  - Real names are never rejected: `screenName` can only ask for a review.
 *  - Evasion (leetspeak, repeated letters, separators between letters, look-alike scripts) is resolved by the
 *    `obscenity` transformers and by a bounded cross-boundary check.
 */

export type ScreenSeverity = "clean" | "review" | "severe";
export type ScreenResult = { severity: ScreenSeverity; matches: string[] };

// ---------------------------------------------------------------- matchers
type Meta = { originalWord: string };

const dataset = new DataSet<Meta>()
  .addAll(englishDataset as DataSet<Meta>)
  .addPhrase((p) => p.setMetadata({ originalWord: "hitler" }).addPattern(pattern`|hitler|`))
  .addPhrase((p) => p.setMetadata({ originalWord: "nazi" }).addPattern(pattern`|nazi|`).addPattern(pattern`|nazis|`))
  .addPhrase((p) => p.setMetadata({ originalWord: "cunt" }).addPattern(pattern`cvnt`).addPattern(pattern`|kunt|`))
  .addPhrase((p) => p.setMetadata({ originalWord: "pedophile" }).addPattern(pattern`|pedophile|`).addPattern(pattern`|paedophile|`))
  .addPhrase((p) => p.setMetadata({ originalWord: "faggot" }).addPattern(pattern`|faggot|`));

const built = dataset.build();

let _matcher: RegExpMatcher | null = null;
let _spacedMatcher: RegExpMatcher | null = null;

function matcher() {
  return (_matcher ??= new RegExpMatcher({
    ...built,
    blacklistMatcherTransformers: englishRecommendedBlacklistMatcherTransformers,
    whitelistMatcherTransformers: englishRecommendedWhitelistMatcherTransformers,
  }));
}

/** Ignores every non-letter, so `f u c k` and `f_u_c_k` collapse to `fuck`. Used only for the bounded cross-boundary check. */
function spacedMatcher() {
  return (_spacedMatcher ??= new RegExpMatcher({
    ...built,
    blacklistMatcherTransformers: [...englishRecommendedBlacklistMatcherTransformers, skipNonAlphabeticTransformer()],
    whitelistMatcherTransformers: englishRecommendedWhitelistMatcherTransformers,
  }));
}

type Hit = { word: string; start: number; end: number };

function hits(m: RegExpMatcher, text: string): Hit[] {
  return m.getAllMatches(text, true).map((x) => {
    const { phraseMetadata } = dataset.getPayloadWithPhraseMetadata(x);
    return { word: phraseMetadata?.originalWord ?? "", start: x.startIndex, end: x.endIndex };
  });
}

// ---------------------------------------------------------------- normalization helpers
const FOLD_LETTERS: Record<string, string> = { ß: "ss", ø: "o", œ: "oe", æ: "ae", đ: "d", ð: "d", þ: "th", ł: "l", ı: "i" };

/** ASCII-ish canonical form for allowlist lookups. */
function canon(token: string): string {
  return token
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[ßøœæđðþłı]/g, (c) => FOLD_LETTERS[c] ?? c)
    .replace(/['’ʼ‘`´ʻ]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function isAllowlisted(token: string): boolean {
  const c = canon(token);
  if (!c) return false;
  if (ALLOWED_TOKENS.has(c)) return true;
  return ALLOWED_PREFIXES.some((p) => c.startsWith(p));
}

const HAS_LATIN = /\p{Script=Latin}/u;
const HAS_CYRILLIC_OR_GREEK = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

/** Letters of a token that look Latin and look Cyrillic/Greek together (UTS #39 mixed-script risk). */
export function isMixedScript(token: string): boolean {
  return HAS_LATIN.test(token) && HAS_CYRILLIC_OR_GREEK.test(token);
}

/** Separator characters: everything that is not a letter, number, mark, or a symbol commonly used as a leet letter. */
const TOKEN_SPLIT = /[^\p{L}\p{N}\p{M}'’ʻ$@!|+*]+/u;

function tokenize(text: string): string[] {
  return text.split(TOKEN_SPLIT).filter(Boolean);
}

const RANK: Record<ScreenSeverity, number> = { clean: 0, review: 1, severe: 2 };
function worst(a: ScreenSeverity, b: ScreenSeverity): ScreenSeverity {
  return RANK[a] >= RANK[b] ? a : b;
}

// ---------------------------------------------------------------- token analysis
/** Does the matched span make up the whole word, ignoring digits, symbols and plain inflections? */
function coversWholeWord(token: string, start: number, end: number): boolean {
  const before = token.slice(0, start).replace(/[^\p{L}]/gu, "");
  const after = token.slice(end + 1).replace(/[^\p{L}]/gu, "").toLowerCase();
  // Digits and symbols around a term do not hide it ("fuck123", "bitch!"); stray letters before it mean it is embedded,
  // and only a plain inflection after it counts as the same word ("dicks", "shitty").
  return before === "" && (after === "" || WORD_SUFFIXES.has(after));
}

/**
 * strict (handles): any whole-token dataset term is severe.
 * text (titles, bios, comments, names): only hate terms are severe; other profanity and anything embedded asks for a review.
 */
function analyzeToken(rawToken: string, strict: boolean): { severity: ScreenSeverity; matches: string[] } {
  const token = rawToken.toLowerCase();
  const mixed = isMixedScript(token);
  // Single-script non-Latin words (Cyrillic, Arabic, Han, ...) are never run through the English matcher.
  if (!HAS_LATIN.test(token) && !mixed) return { severity: "clean", matches: [] };
  if (isAllowlisted(token)) return { severity: mixed ? "review" : "clean", matches: [] };

  let severity: ScreenSeverity = mixed ? "review" : "clean";
  const matches: string[] = [];
  const severeWord = (word: string) => (strict ? true : HATE_TERMS.has(word));
  for (const h of hits(matcher(), token)) {
    matches.push(h.word);
    if (coversWholeWord(token, h.start, h.end)) {
      severity = worst(severity, severeWord(h.word) ? "severe" : "review");
    } else if ((strict ? STRONG_TERMS.has(h.word) : HATE_TERMS.has(h.word)) && h.end - h.start + 1 >= 4) {
      severity = "severe";
    } else {
      severity = worst(severity, "review");
    }
  }
  return { severity, matches };
}

/**
 * Evasion by splitting a word with separators or spaces (`f u c k`, `f_u_c_k`, `fu ck`). Only strong terms count,
 * and only when the pieces are small, so ordinary neighbouring words ("orbit chill") never combine into a hit.
 */
function crossBoundary(parts: string[], strict: boolean): { severity: ScreenSeverity; matches: string[] } {
  const nonEmpty = parts.map((p) => p.toLowerCase()).filter(Boolean);
  if (nonEmpty.length < 2) return { severity: "clean", matches: [] };
  const joined = nonEmpty.join("");
  const bounds: Array<[number, number]> = [];
  let at = 0;
  for (const p of nonEmpty) {
    bounds.push([at, at + p.length - 1]);
    at += p.length;
  }
  let severity: ScreenSeverity = "clean";
  const matches: string[] = [];
  for (const h of hits(spacedMatcher(), joined)) {
    const pieces = bounds.map(([a, b]) => Math.min(b, h.end) - Math.max(a, h.start) + 1).filter((n) => n > 0);
    if (pieces.length < 2) continue; // inside one part: already judged per token
    // A word spelled out one letter at a time is deliberate, whatever the word.
    const spelledOut = pieces.length >= 3 && pieces.every((n) => n <= 1);
    if (!(pieces.some((n) => n <= 1) || pieces.every((n) => n <= 2))) continue;
    if (strict) {
      if (STRONG_TERMS.has(h.word) || spelledOut) severity = "severe";
      else continue; // ambiguous term split across parts: not worth refusing a handle
    } else if (HATE_TERMS.has(h.word)) {
      severity = "severe";
    } else if (STRONG_TERMS.has(h.word) || spelledOut) {
      severity = worst(severity, "review");
    } else {
      continue;
    }
    matches.push(h.word);
  }
  return { severity, matches };
}

/** Runs of short tokens (plus one adjacent token each side) that could be a spelled-out word. */
function spelledRuns(tokens: string[]): string[][] {
  const runs: string[][] = [];
  let i = 0;
  while (i < tokens.length) {
    if ([...tokens[i]].length <= 2) {
      let j = i;
      while (j + 1 < tokens.length && [...tokens[j + 1]].length <= 2) j++;
      const from = i > 0 && [...tokens[i - 1]].length <= 4 ? i - 1 : i;
      const to = j + 1 < tokens.length && [...tokens[j + 1]].length <= 4 ? j + 1 : j;
      if (to > from) runs.push(tokens.slice(from, to + 1));
      i = j + 1;
    } else {
      i++;
    }
  }
  return runs;
}

// ---------------------------------------------------------------- public API
/**
 * Screen free text (titles, bios, comments, names). `severe` is for strong abuse and should be blocked;
 * `review` means ambiguous and should be flagged for a person, never refused.
 */
export function screenText(text: string): ScreenResult {
  const normalized = text.normalize("NFKC");
  const tokens = tokenize(normalized);
  let severity: ScreenSeverity = "clean";
  const matches: string[] = [];
  for (const t of tokens) {
    const r = analyzeToken(t, false);
    severity = worst(severity, r.severity);
    matches.push(...r.matches);
  }
  for (const run of spelledRuns(tokens.filter((t) => !isAllowlisted(t)))) {
    const r = crossBoundary(run, false);
    severity = worst(severity, r.severity);
    matches.push(...r.matches);
  }
  return { severity, matches: [...new Set(matches)] };
}

/**
 * A real name is never rejected for wording. At most it is queued for a human to look at.
 */
export function screenName(name: string): { review: boolean } {
  return { review: screenText(name).severity !== "clean" };
}

// ---------------------------------------------------------------- handles
export const HANDLE_RE = /^[a-z0-9_]{3,24}$/;

export function normalizeHandle(input: string): string {
  return input.normalize("NFKC").trim().replace(/^@/, "").toLowerCase();
}

/**
 * Skeleton for look-alike comparison: removes separators and folds characters that read alike
 * (0/o, 1/l/i, rn/m, vv/w, common leet digits) then collapses repeated letters.
 * `handleSkeletonSql` in ./handles.ts implements the identical transform for database comparison.
 */
export function handleSkeleton(handle: string): string {
  return handle
    .toLowerCase()
    .replace(/_/g, "")
    .replace(/[0]/g, "o")
    .replace(/[1i|]/g, "l")
    .replace(/5/g, "s")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/7/g, "t")
    .replace(/rn/g, "m")
    .replace(/vv/g, "w")
    .replace(/(.)\1+/g, "$1");
}

const RESERVED_SKELETONS = new Set([...RESERVED_HANDLES].map(handleSkeleton));

export type HandleScreen = { ok: true; review?: boolean } | { ok: false; reason: "format" | "reserved" | "unavailable" };

/**
 * Screen a handle (format, reserved names and their look-alikes, abusive wording). Availability against existing
 * members is a database question handled by `checkHandleAvailable` in ./handles.ts.
 * Abusive wording gets the neutral reason "unavailable" so the member is never told which word tripped it.
 */
export function screenHandle(input: string): HandleScreen {
  const handle = input.toLowerCase();
  if (!HANDLE_RE.test(handle) || handle.startsWith("_") || handle.endsWith("_") || handle.includes("__") || /^\d+$/.test(handle)) {
    return { ok: false, reason: "format" };
  }
  const parts = handle.split("_");
  const plainParts = parts.map((p) => p.replace(/\d+$/, "").replace(/^\d+/, ""));
  if (
    RESERVED_HANDLES.has(handle) ||
    // `former_<member number>` is what a deleted member's tombstone is renamed to (lib/account/deletion.ts).
    /^former_?\d+$/.test(handle) ||
    RESERVED_SKELETONS.has(handleSkeleton(handle)) ||
    plainParts.some((p) => RESERVED_PARTS.has(p)) ||
    RESERVED_PARTS.has(handle.replace(/\d+$/, ""))
  ) {
    return { ok: false, reason: "reserved" };
  }

  let severity: ScreenSeverity = "clean";
  for (const part of parts) severity = worst(severity, analyzeToken(part, true).severity);
  if (severity !== "severe") severity = worst(severity, crossBoundary(parts.filter((p) => !isAllowlisted(p)), true).severity);
  // Leet digits inside a single run (`sh1t`, `fvck`) are resolved by the matcher; trailing digits are ignored by coverage.
  if (severity === "severe") return { ok: false, reason: "unavailable" };
  return severity === "review" ? { ok: true, review: true } : { ok: true };
}
