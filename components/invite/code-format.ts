/**
 * Invite code input helpers (pure, shared by client and server).
 *
 * A code looks like `PN-7K2M-QX9D`: the fixed prefix `PN`, then eight characters in two groups of four.
 * `parseCodeInput` accepts whatever a person might type or paste: lower case, missing hyphens, a
 * missing prefix, or a full invitation link such as `https://theprojectnet.com/join/PN-7K2M-QX9D`.
 */

export const CODE_PREFIX = "PN";
export const CODE_BODY_LENGTH = 8;

const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Pull the code portion out of a pasted `/join/<code>` link, or return the input unchanged. */
function fromLink(raw: string): string {
  const match = /\/join\/([^?#/\s]*)/i.exec(raw);
  if (!match) return raw;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Returns the eight-character body of a code (without the `PN` prefix), upper-cased and truncated.
 * Never throws; returns "" when nothing usable is present.
 */
export function parseCodeInput(raw: string): string {
  const value = fromLink(raw.trim());
  let body = clean(value);
  // A leading "PN-" is the fixed prefix (shown in the field or pasted with the code), not part of the body.
  if (/^PN[\s_-]/i.test(value)) body = body.slice(CODE_PREFIX.length);
  // Someone typed the prefix themselves without a separator: PN7K2MQX9D.
  else if (body.length > CODE_BODY_LENGTH && body.startsWith(CODE_PREFIX)) body = body.slice(CODE_PREFIX.length);
  // Typed "PN" first and kept going: body overflowed because the prefix was counted as data.
  if (body.length > CODE_BODY_LENGTH && body.startsWith(CODE_PREFIX)) body = body.slice(CODE_PREFIX.length);
  return body.slice(0, CODE_BODY_LENGTH);
}

/** Format a body as `PN-XXXX-XXXX`, adding hyphens only as characters arrive. Empty body gives "". */
export function formatCode(body: string): string {
  if (!body) return "";
  const head = body.slice(0, 4);
  const tail = body.slice(4, CODE_BODY_LENGTH);
  return tail ? `${CODE_PREFIX}-${head}-${tail}` : `${CODE_PREFIX}-${head}`;
}

export function isCompleteCode(body: string): boolean {
  return body.length === CODE_BODY_LENGTH;
}

/** The route a complete code redeems at. */
export function joinPath(body: string): string {
  return `/join/${formatCode(body)}`;
}
