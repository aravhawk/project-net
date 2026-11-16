/** Collection limits. Apart from ./validation so client components do not ship zod for a number. */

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

