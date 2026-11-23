import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRuns, appSlugs } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { slugProblem, slugify, SLUG_HOLD_DAYS, SLUG_PROBLEM_MESSAGES } from "./app-slug";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A build in any of these states uses its address, so a new build may not take that address over. */
const LIVE_STATUSES = ["queued", "running", "needs_input", "done"] as const;

/** When a freed address can be claimed by someone else. */
export const holdEndsAt = (releasedAt: Date): Date => new Date(releasedAt.getTime() + SLUG_HOLD_DAYS * DAY_MS);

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
const heldMessage = (until: Date) => `That address was used by an app that was deleted recently. It is held until ${until.toISOString().slice(0, 10)}. Pick another.`;
const heldError = (until: Date) => new UserError(heldMessage(until), "slug_taken");

export type SlugAvailability = { state: "free" } | { state: "invalid" | "taken" | "held"; message: string; suggestion: string | null };

/**
 * Claims an address for a run, or throws a UserError saying why it cannot. One statement does the work: the primary key makes
 * two members claiming the same name at once resolve to one winner, and a row that was released and whose hold has run out is
 * taken over in that same statement. The hold (SLUG_HOLD_DAYS) is all that keeps a freed name from the next member: the browser
 * origin of an app is its address, so a new app on a name inherits what visitors of the old one saved there (accepted, see
 * docs/operations.md). The only other way in is an address the member already owns that no build of theirs
 * uses (a failed or stopped build that is tried again, or a name they chose earlier and never deployed to). Call it inside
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

  const claimed = await tx
    .insert(appSlugs)
    .values({ slug, userId, runId, createdAt: now })
    .onConflictDoUpdate({
      target: appSlugs.slug,
      set: { userId, runId, releasedAt: null, createdAt: now },
      setWhere: and(isNotNull(appSlugs.releasedAt), lte(appSlugs.releasedAt, new Date(now.getTime() - SLUG_HOLD_DAYS * DAY_MS))),
    })
    .returning({ slug: appSlugs.slug });
  if (claimed.length > 0) return;

  const [row] = await tx.select().from(appSlugs).where(eq(appSlugs.slug, slug));
  if (!row) throw takenError();
  if (row.releasedAt) throw heldError(holdEndsAt(row.releasedAt));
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
export async function checkAppSlug(db: DbOrTx, userId: string, slug: string, now = new Date()): Promise<SlugAvailability> {
  const problem = slugProblem(slug);
  if (problem) return { state: "invalid", message: SLUG_PROBLEM_MESSAGES[problem], suggestion: null };
  const [row] = await db.select().from(appSlugs).where(eq(appSlugs.slug, slug));
  if (!row) {
    const legacy = await unregisteredOwner(db, slug);
    if (!legacy || legacy.userId === userId) return { state: "free" };
    return { state: "taken", message: "That address is taken. Pick another.", suggestion: await suggestFree(db, slug, now) };
  }
  if (row.releasedAt) {
    const until = holdEndsAt(row.releasedAt);
    if (until <= now) return { state: "free" };
    return { state: "held", message: heldMessage(until), suggestion: await suggestFree(db, slug, now) };
  }
  if (row.userId === userId) {
    const [inUse] = await db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(and(eq(agentRuns.userId, userId), eq(agentRuns.appSlug, slug), inArray(agentRuns.status, [...LIVE_STATUSES])))
      .limit(1);
    if (!inUse) return { state: "free" };
  }
  return { state: "taken", message: "That address is taken. Pick another.", suggestion: await suggestFree(db, slug, now) };
}

async function suggestFree(db: DbOrTx, slug: string, now: Date): Promise<string | null> {
  const stem = slug.slice(0, 36);
  const candidates = Array.from({ length: 9 }, (_, i) => `${stem}-${i + 2}`);
  const rows = await db.select({ slug: appSlugs.slug, releasedAt: appSlugs.releasedAt }).from(appSlugs).where(inArray(appSlugs.slug, candidates));
  const unavailable = new Set(rows.filter((r) => !r.releasedAt || holdEndsAt(r.releasedAt) > now).map((r) => r.slug));
  return candidates.find((c) => !unavailable.has(c) && slugProblem(c) === null) ?? null;
}

/**
 * Frees every address a member owns because their account is being erased (lib/account/deletion.ts), after the Worker deleted
 * the apps. The rows stay, with no owner and no run, so the name is held for SLUG_HOLD_DAYS and then can be claimed again; the
 * hold is what stops a name that people may have linked to from going to someone else at once.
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
 * Worker still refuses it (its tombstone lasts as long as the hold). A row owned by another member is never touched.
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

/**
 * Deletes the rows of addresses whose hold has ended, so nothing about a deleted app's name is kept longer than the 30 days the
 * privacy page states. Run by the maintenance job; a name with no row is free to claim, exactly as one whose hold ran out.
 */
export async function purgeExpiredAppSlugs(db: DbOrTx, now = new Date()): Promise<number> {
  const rows = await db
    .delete(appSlugs)
    .where(and(isNotNull(appSlugs.releasedAt), lte(appSlugs.releasedAt, new Date(now.getTime() - SLUG_HOLD_DAYS * DAY_MS))))
    .returning({ slug: appSlugs.slug });
  return rows.length;
}
