/**
 * The house copy rules (docs/design.md) applied to text the model writes for the member to read: no em or en dashes,
 * no exclamation marks, no emoji. Applied to plan titles, messages, summaries and status verbs, never to code.
 */
export function cleanCopy(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .replace(/\s*[\u2013\u2014]\s*/g, ", ")
    .replace(/!(?=\s|$)/g, ".")
    .replace(/[ \t]{2,}/g, " ");
}

/** Cuts text to `max` characters on a word boundary and adds nothing: the caller decides how to show the cut. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  if (text[max] === " ") return cut.trimEnd();
  return (space > max * 0.4 ? cut.slice(0, space) : cut).trimEnd();
}

/** The first sentence of a text, at most `max` characters, ending in a full stop. Empty when the text has no words. */
export function firstSentence(text: string, max = 200): string {
  const flat = cleanCopy(text).replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const match = /^.+?[.?](?=\s|$)/.exec(flat);
  const sentence = clip(match ? match[0] : flat, max).replace(/[.:;,]+$/, "");
  return sentence ? `${sentence}.` : "";
}
