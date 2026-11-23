import "server-only";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRuns, appSlugs } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { slugProblem, slugify, SLUG_PROBLEM_MESSAGES } from "./app-slug";

/** A build in any of these states uses its address, so a new build may not take that address over. */
const LIVE_STATUSES = ["queued", "running", "needs_input", "done"] as const;

/**
 * The first run of another kind of build that already uses `slug` without a registry row: an app assigned by the code that ran
 * before addresses had owners, which can still be serving requests while a deployment builds and so keeps writing
 * `agent_runs.app_slug` after migration 0016 copied what it saw. `app_slugs` is the authority once a row exists.
 */
async function unregisteredOwner(tx: DbOrTx, slug: string, excludeRunId?: string) {
  const [run] = await tx
    .select({ id: agentRuns.id, userId: agentRuns.userId, createdAt: agentRuns.createdAt })
    .from(agentRuns)
    .where(and(eq(agentRuns.appSlug, slug), ne(agentRuns.agent, "launch_kit"), excludeRunId ? ne(agentRuns.id, excludeRunId) : undefined))
    .orderBy(asc(agentRuns.createdAt))
    .limit(1);
  return run ?? null;
}

const takenError = () => new UserError("That address is taken. Pick another.", "slug_taken");
const HELD_MESSAGE = "That address was used by an app that was deleted. Addresses are never reused. Pick another.";
const heldError = () => new UserError(HELD_MESSAGE, "slug_taken");

export type SlugAvailability = { state: "free" } | { state: "invalid" | "taken" | "held"; message: string; suggestion: string | null };

/**
 * Claims an address for a run, or throws a UserError saying why it cannot. One statement does the work: the primary key makes
 * two members claiming the same name at once resolve to one winner. A released address is never claimed again: the browser
 * origin of an app (its saved data, its permissions) is its address, so handing the address to another member would hand them
 * the origin the earlier app's visitors still hold. The only other way in is an address the member already owns that no
 * build of theirs uses (a failed or stopped build that is tried again, or a name they chose earlier and never deployed to). Call it inside
 * the transaction that creates or starts the run, with the owner's row locked, so a retry cannot race itself. An address that an
 * older run uses but that has no row yet is registered to that run's owner first, so it is never given to anyone else.
 */
export async function claimAppSlug(tx: DbOrTx, input: { slug: string; userId: string; runId: string; now?: Date }): Promise<void> {
  const { slug, userId, runId } = input;
  const now = input.now ?? new Date();
  const problem = slugProblem(slug);
  if (problem) throw new UserError(SLUG_PROBLEM_MESSAGES[problem], problem === "reserved" ? "slug_taken" : "invalid");

  const legacy = await unregisteredOwner(tx, slug, runId);
  if (legacy) await tx.insert(appSlugs).values({ slug, userId: legacy.userId, runId: legacy.id, createdAt: legacy.createdAt }).onConflictDoNothing();

  const claimed = await tx.insert(appSlugs).values({ slug, userId, runId, createdAt: now }).onConflictDoNothing().returning({ slug: appSlugs.slug });
  if (claimed.length > 0) return;

  const [row] = await tx.select().from(appSlugs).where(eq(appSlugs.slug, slug));
  if (!row) throw takenError();
  if (row.releasedAt) throw heldError();
  if (row.userId !== userId) throw takenError();
  const [inUse] = await tx
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.userId, userId), eq(agentRuns.appSlug, slug), inArray(agentRuns.status, [...LIVE_STATUSES]), ne(agentRuns.id, runId)))
    .limit(1);
  if (inUse) throw takenError();
  await tx.update(appSlugs).set({ runId }).where(and(eq(appSlugs.slug, slug), eq(appSlugs.userId, userId), isNull(appSlugs.releasedAt)));
}

/**
 * Claims the first free address for a request that did not pick one: its first words, then the same with -2, -3 and so on, and
 * as a last resort a piece of the run id. Used for runs created without an address (a retry of a build from before addresses
 * were chosen); the build forms always send the member's own choice.
 */
export async function claimAutoSlug(tx: DbOrTx, input: { text: string; userId: string; runId: string; now?: Date }): Promise<string> {
  const base = slugify(input.text.split(/\s+/).slice(0, 4).join(" "));
  const stem = base || "my-app";
  const suffix = input.runId.replaceAll("-", "").slice(0, 8);
  const candidates = [stem, ...Array.from({ length: 19 }, (_, i) => `${stem.slice(0, 36)}-${i + 2}`), `${stem.slice(0, 30)}-${suffix}`];
  for (const slug of candidates) {
    try {
      await claimAppSlug(tx, { slug, userId: input.userId, runId: input.runId, now: input.now });
      return slug;
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
    }
  }
  throw takenError();
}

/**
 * What the build form shows while the member types: whether `slug` is free for them, with a free alternative when it is not.
 * Read only; the claim itself (claimAppSlug) is what decides.
 */
export async function checkAppSlug(db: DbOrTx, userId: string, slug: string): Promise<SlugAvailability> {
  const problem = slugProblem(slug);
  if (problem) return { state: "invalid", message: SLUG_PROBLEM_MESSAGES[problem], suggestion: null };
  const [row] = await db.select().from(appSlugs).where(eq(appSlugs.slug, slug));
  if (!row) {
    const legacy = await unregisteredOwner(db, slug);
    if (!legacy || legacy.userId === userId) return { state: "free" };
    return { state: "taken", message: "That address is taken. Pick another.", suggestion: await suggestFree(db, slug) };
  }
  if (row.releasedAt) return { state: "held", message: HELD_MESSAGE, suggestion: await suggestFree(db, slug) };
  if (row.userId === userId) {
    const [inUse] = await db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(and(eq(agentRuns.userId, userId), eq(agentRuns.appSlug, slug), inArray(agentRuns.status, [...LIVE_STATUSES])))
      .limit(1);
    if (!inUse) return { state: "free" };
  }
  return { state: "taken", message: "That address is taken. Pick another.", suggestion: await suggestFree(db, slug) };
}

async function suggestFree(db: DbOrTx, slug: string): Promise<string | null> {
  const stem = slug.slice(0, 36);
  const candidates = Array.from({ length: 9 }, (_, i) => `${stem}-${i + 2}`);
  const rows = await db.select({ slug: appSlugs.slug }).from(appSlugs).where(inArray(appSlugs.slug, candidates));
  const unavailable = new Set(rows.map((r) => r.slug));
  return candidates.find((c) => !unavailable.has(c) && slugProblem(c) === null) ?? null;
}

/**
 * Frees every address a member owns because their account is being erased (lib/account/deletion.ts), after the Worker deleted
 * the apps. The rows stay, with no owner and no run, and the name is never claimed again (see claimAppSlug).
 */
export async function releaseAppSlugs(tx: DbOrTx, userId: string, now = new Date()): Promise<void> {
  await tx
    .update(appSlugs)
    .set({ releasedAt: now, userId: null, runId: null })
    .where(and(eq(appSlugs.userId, userId), isNull(appSlugs.releasedAt)));
}

/**
 * Releases specific addresses of a member after their apps were deleted, and records the release even for an address that has
 * no registry row (a legacy app a writer finished after the backfill, #19): without a row the name would look free while the
 * Worker still refuses it. A row owned by another member is never touched.
 */
export async function releaseAppSlugsOf(tx: DbOrTx, userId: string, slugs: string[], now = new Date()): Promise<void> {
  if (slugs.length === 0) return;
  await tx.update(appSlugs).set({ releasedAt: now, userId: null, runId: null }).where(and(inArray(appSlugs.slug, slugs), eq(appSlugs.userId, userId), isNull(appSlugs.releasedAt)));
  await tx
    .insert(appSlugs)
    .values(slugs.map((slug) => ({ slug, userId: null, runId: null, releasedAt: now, createdAt: now })))
    .onConflictDoNothing();
}

/**
 * Makes sure the address a run uses has a registry row that names its owner. An app written by the code that ran before addresses
 * had owners, and finished after migration 0016 copied what it saw, has none; the member who ran it is the owner unless an
 * earlier run of another member used the name first. Returns whether the registry now names this member and is not released.
 * Call it inside the owner's transaction.
 */
export async function reconcileAppSlug(tx: DbOrTx, input: { slug: string; userId: string; runId: string }): Promise<boolean> {
  const [row] = await tx.select().from(appSlugs).where(eq(appSlugs.slug, input.slug));
  if (row) return row.userId === input.userId && row.releasedAt === null;
  const first = await unregisteredOwner(tx, input.slug);
  if (!first || first.userId !== input.userId) return false;
  await tx.insert(appSlugs).values({ slug: input.slug, userId: input.userId, runId: first.id, createdAt: first.createdAt }).onConflictDoNothing();
  const [created] = await tx.select().from(appSlugs).where(eq(appSlugs.slug, input.slug));
  return created?.userId === input.userId && created.releasedAt === null;
}
