import "server-only";
import { and, eq, inArray, isNotNull, isNull, lte, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { agentRuns, appSlugs } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { slugProblem, slugify, SLUG_HOLD_DAYS, SLUG_PROBLEM_MESSAGES } from "./app-slug";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A build in any of these states uses its address, so a new build may not take that address over. */
const LIVE_STATUSES = ["queued", "running", "needs_input", "done"] as const;

/** When a freed address can be claimed by someone else. */
export const holdEndsAt = (releasedAt: Date): Date => new Date(releasedAt.getTime() + SLUG_HOLD_DAYS * DAY_MS);

const takenError = () => new UserError("That address is taken. Pick another.", "slug_taken");
const heldError = (until: Date) =>
  new UserError(`That address was used by an app that was deleted recently. It is held until ${until.toISOString().slice(0, 10)}. Pick another.`, "slug_taken");

export type SlugAvailability = { state: "free" } | { state: "invalid" | "taken" | "held"; message: string; suggestion: string | null };

/**
 * Claims an address for a run, or throws a UserError saying why it cannot. One statement does the work: the primary key makes
 * two members claiming the same name at once resolve to one winner, and a row that was released and whose hold has run out is
 * taken over in that same statement. The only other way in is an address the member already owns that no build of theirs
 * uses (a failed or stopped build that is tried again, or a name they chose earlier and never deployed to). Call it inside
 * the transaction that creates or starts the run, with the owner's row locked, so a retry cannot race itself.
 */
export async function claimAppSlug(tx: DbOrTx, input: { slug: string; userId: string; runId: string; now?: Date }): Promise<void> {
  const { slug, userId, runId } = input;
  const now = input.now ?? new Date();
  const problem = slugProblem(slug);
  if (problem) throw new UserError(SLUG_PROBLEM_MESSAGES[problem], problem === "reserved" ? "slug_taken" : "invalid");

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
  if (!row) return { state: "free" };
  if (row.releasedAt) {
    const until = holdEndsAt(row.releasedAt);
    if (until <= now) return { state: "free" };
    return { state: "held", message: `That address was used by an app that was deleted recently. It is held until ${until.toISOString().slice(0, 10)}. Pick another.`, suggestion: await suggestFree(db, slug, now) };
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
