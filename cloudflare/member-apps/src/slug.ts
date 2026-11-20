import { slugProblem } from "../../../lib/agents/app-slug";

/**
 * The names and rules come from lib/agents/app-slug.ts, the same file the app validates with, so the two cannot drift.
 * Add every new DNS record of the joinpn.com zone to RESERVED_SLUGS there, in the same change as the record.
 */
export { isArtifactSlug, RESERVED_SLUGS, SLUG_PATTERN } from "../../../lib/agents/app-slug";

/** True when `slug` may name an app: a valid label that is not reserved and not in Launch Kit's `lk-` namespace. */
export const isAppSlug = (slug: string): boolean => slugProblem(slug) === null;
