/**
 * Shell quoting for commands the app builds and sends to a sandbox. Every value that is not a literal written in this
 * repository goes through `shellQuote`: single quotes disable every expansion, and the only character that can end a
 * quoted string, the single quote, is rewritten.
 */

/** Quotes one word for a POSIX shell. Throws on a NUL byte, which no shell can carry. */
export function shellQuote(value: string): string {
  if (value.includes("\0")) throw new Error("A shell argument cannot contain a NUL byte.");
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Quotes each word and joins them with spaces. */
export function shellJoin(words: readonly string[]): string {
  return words.map(shellQuote).join(" ");
}

/** A name safe to use as an environment variable key. */
export function isEnvName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}
