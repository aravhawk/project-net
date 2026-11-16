const FILLER = new Set(["&", "and", "of", "the", "for", "to", "in"]);

/**
 * Two letters that stand for a space, drawn on its square stamp: the first letters of its first two significant words
 * ("Software & Systems" gives SS, "AI & Machine Learning" gives AM), or the first two letters of a single word.
 * Pure, so it is shared by server components and tests.
 */
export function spaceStamp(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w.toLowerCase()) && /[\p{L}\p{N}]/u.test(w));
  if (words.length === 0) return "?";
  const letters = (w: string) => Array.from(w).filter((c) => /[\p{L}\p{N}]/u.test(c));
  const first = letters(words[0]);
  const stamp = words.length > 1 ? [first[0], letters(words[1])[0]] : first.slice(0, 2);
  return stamp.join("").toUpperCase();
}
