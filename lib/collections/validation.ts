import { z } from "zod";

/** Pure rules, shared by the service and the forms so inline errors match the server. */
export const COLLECTION_LIMITS = {
  name: 60,
  description: 280,
  /** Collections per member. */
  perMember: 50,
  /** Entries per collection. */
  perCollection: 500,
} as const;

export const COLLECTION_VISIBILITIES = ["private", "members"] as const;
export type CollectionVisibility = (typeof COLLECTION_VISIBILITIES)[number];

const name = z
  .string()
  .transform((v) => v.replace(/\s+/g, " ").trim())
  .pipe(
    z
      .string()
      .min(1, "Give the collection a name.")
      .max(COLLECTION_LIMITS.name, `Names can be up to ${COLLECTION_LIMITS.name} characters.`),
  );

const description = z
  .string()
  .transform((v) => v.trim())
  .pipe(z.string().max(COLLECTION_LIMITS.description, `Descriptions can be up to ${COLLECTION_LIMITS.description} characters.`))
  .transform((v) => (v ? v : null));

const visibility = z.enum(COLLECTION_VISIBILITIES, "Choose who can see this collection.");

export const createCollectionInput = z.object({
  name,
  description: description.optional().transform((v) => v ?? null),
  visibility: visibility.optional().transform((v) => v ?? "private"),
});
export const updateCollectionInput = z.object({
  name: name.optional(),
  description: description.optional(),
  visibility: visibility.optional(),
});

export type CreateCollectionInput = z.input<typeof createCollectionInput>;
export type UpdateCollectionInput = z.input<typeof updateCollectionInput>;

export function firstIssue(error: z.ZodError) {
  return error.issues[0]?.message ?? "Check the collection details.";
}
