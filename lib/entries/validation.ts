import { z } from "zod";
import { UserError } from "@/lib/errors";

/**
 * Entry input validation. Pure (no server-only), shared by the service, server actions and the composer
 * so inline field errors on the client match what the server enforces.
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

export const PROJECT_STATUSES = ["idea", "building", "shipped", "paused", "archived"] as const;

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

const tag = z
  .string()
  .transform(normalizeTag)
  .pipe(
    z
      .string()
      .min(1, "Tags cannot be empty.")
      .max(LIMITS.tagLength, `Tags can be up to ${LIMITS.tagLength} characters.`)
      .regex(/^[a-z0-9-]+$/, "Tags use lowercase letters, numbers and hyphens."),
  );

export const tagsSchema = z
  .array(tag)
  .transform((tags) => [...new Set(tags)])
  .pipe(z.array(z.string()).max(LIMITS.tags, `Use at most ${LIMITS.tags} tags.`));

const httpsUrl = z
  .string()
  .trim()
  .max(500, "That link is too long.")
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname.includes(".");
    } catch {
      return false;
    }
  }, "Use a full link that starts with https://");

export const linkSchema = z.object({
  label: z.string().trim().min(1, "Give the link a label.").max(LIMITS.linkLabel, `Labels can be up to ${LIMITS.linkLabel} characters.`),
  url: httpsUrl,
});

const linksSchema = z.array(linkSchema).max(LIMITS.links, `Add at most ${LIMITS.links} links.`).default([]);

const bodyOptional = z.string().max(LIMITS.body, `The body can be up to ${LIMITS.body.toLocaleString("en")} characters.`).default("");
const bodyRequired = z
  .string()
  .trim()
  .min(1, "Write something here.")
  .max(LIMITS.body, `The body can be up to ${LIMITS.body.toLocaleString("en")} characters.`);

const space = z.uuid("Choose a space.");
const optionalUpload = z.uuid().nullish().transform((v) => v ?? null);

export const projectInput = z.object({
  kind: z.literal("project"),
  spaceId: space,
  title: z.string().trim().min(1, "Give the project a title.").max(LIMITS.title, `Titles can be up to ${LIMITS.title} characters.`),
  summary: z
    .string()
    .trim()
    .min(1, "Add a one line summary.")
    .max(LIMITS.projectSummary, `Keep the summary under ${LIMITS.projectSummary} characters.`),
  projectStatus: z.enum(PROJECT_STATUSES, "Choose a status."),
  links: linksSchema,
  coverUploadId: optionalUpload,
  tags: tagsSchema.default([]),
  body: bodyOptional,
});

export const updateInput = z.object({
  kind: z.literal("update"),
  parentId: z.uuid("Choose a project."),
  title: z
    .string()
    .trim()
    .max(LIMITS.title, `Titles can be up to ${LIMITS.title} characters.`)
    .nullish()
    .transform((v) => (v ? v : null)),
  tags: tagsSchema.default([]),
  body: bodyRequired,
});

export const researchInput = z.object({
  kind: z.literal("research"),
  spaceId: space,
  title: z.string().trim().min(1, "Give this a title.").max(LIMITS.longTitle, `Titles can be up to ${LIMITS.longTitle} characters.`),
  summary: z.string().trim().min(1, "Add an abstract.").max(LIMITS.abstract, `Keep the abstract under ${LIMITS.abstract.toLocaleString("en")} characters.`),
  links: linksSchema,
  coverUploadId: optionalUpload,
  tags: tagsSchema.default([]),
  body: bodyOptional,
});

export const askInput = z.object({
  kind: z.literal("ask"),
  spaceId: space,
  title: z.string().trim().min(1, "Phrase your question as a title.").max(LIMITS.longTitle, `Titles can be up to ${LIMITS.longTitle} characters.`),
  tags: tagsSchema.default([]),
  body: bodyRequired,
});

export const noteInput = z.object({
  kind: z.literal("note"),
  spaceId: space,
  tags: tagsSchema.pipe(z.array(z.string()).min(1, "Add at least one tag.")),
  body: z.string().trim().min(1, "Write something here.").max(LIMITS.note, `Notes can be up to ${LIMITS.note} characters.`),
});

export const entryInputSchema = z.discriminatedUnion("kind", [projectInput, updateInput, researchInput, askInput, noteInput]);

export type EntryInput = z.infer<typeof entryInputSchema>;
export type EntryKindInput = EntryInput["kind"];
/** Raw (pre-parse) shape the composer sends. */
export type EntryDraftInput = z.input<typeof entryInputSchema>;

/** Thrown by validation with a map of field name to message. */
export class FieldError extends UserError {
  constructor(
    message: string,
    public fields: Record<string, string>,
  ) {
    super(message, "validation");
    this.name = "FieldError";
  }
}

/** Flatten Zod issues to `{ field: firstMessage }` using dotted paths (links.0.url). */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.join(".") : "form";
    out[key] ??= issue.message;
  }
  return out;
}

export function parseEntryInput(input: unknown): EntryInput {
  const parsed = entryInputSchema.safeParse(input);
  if (!parsed.success) {
    const fields = fieldErrors(parsed.error);
    throw new FieldError(Object.values(fields)[0] ?? "Check the highlighted fields.", fields);
  }
  return parsed.data;
}

export const commentInput = z.object({
  body: z.string().trim().min(1, "Write something first.").max(LIMITS.comment, `Comments can be up to ${LIMITS.comment.toLocaleString("en")} characters.`),
});

export const COMMENT_EDIT_WINDOW_MS = 15 * 60 * 1000;
export const MAX_COMMENT_DEPTH = 2;
