/**
 * Entry limits and small pure helpers. Kept apart from ./validation (which pulls in zod) so client components that only
 * need a number do not ship the validation library to every page.
 */

export const LIMITS = {
  title: 120,
  longTitle: 160,
  projectSummary: 280,
  abstract: 1500,
  note: 500,
  body: 20_000,
  tags: 5,
  tagLength: 32,
  links: 6,
  linkLabel: 60,
  comment: 4_000,
} as const;

/** Normalize a typed tag: trim, drop leading #, lowercase, spaces and underscores become hyphens. */
export function normalizeTag(raw: string) {
  return raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
}

export const COMMENT_EDIT_WINDOW_MS = 15 * 60 * 1000;
export const MAX_COMMENT_DEPTH = 2;
