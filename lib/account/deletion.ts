import "server-only";
import { and, count, eq, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db";
import { launchKitSlug } from "@/lib/agents/app-slug";
import { reconcileAppSlug, releaseAppSlugs } from "@/lib/agents/app-slugs";
import { lockWeekendsOf, settleBeforeErasure } from "@/lib/agents/weekends";
import { lockMemberInstallation, queueRevocation, settleRevocation } from "@/lib/github/revocations";
import {
  agentEventBatches,
  agentEvents,
  agentAuthorizations,
  agentRequests,
  agentRuns,
  appSlugs as appSlugsTable,
  buildWeekends,
  remixes,
  weekendAwards,
  weekendEntries,
  weekendMembers,
  weekendRooms,
  appeals,
  auditLog,
  blocks,
  bookmarks,
  collectionItems,
  collections,
  comments,
  domainClaims,
  entries,
  entryCollaborators,
  flags,
  follows,
  invites,
  mutes,
  usageLedger,
  nameReviews,
  notificationPrefs,
  notifications,
  projectWatches,
  pushOutbox,
  pushSubscriptions,
  rateLimits,
  signals,
  slotGrants,
  spaceMembers,
  tagFollows,
  uploads,
  users,
  verifications,
  type User,
} from "@/lib/db/schema";
import { ACCOUNT_DELETION_GRACE_DAYS } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { assertCanActOnMember, loadActor } from "@/lib/moderation/authz";

/**
 * Account deletion (SPEC §7.3, §9, §11): a member asks, nothing is removed for 30 days, they can cancel by signing in,
 * then a maintenance job purges the account.
 *
 * A member who never invited anyone leaves nothing behind: the users row and the invitation they joined with are
 * deleted, so their inviter's slot is returned and no "Former member" appears in the lineage (otherwise a member could
 * farm slots by inviting their own spare emails). A member who did invite someone becomes a tombstone ("Former member",
 * status deleted) so the people below them keep their place in the lineage, and their inviter's slot stays consumed.
 * A tombstone whose last invitee is later deleted is removed the same way. Everything else the member made or held is
 * removed either way.
 */

export const GRACE_MS = ACCOUNT_DELETION_GRACE_DAYS * 86_400_000;

export const deletionDate = (requestedAt: Date) => new Date(requestedAt.getTime() + GRACE_MS);

export type DeletionSource = "member" | "clerk";

// ---------------------------------------------------------------- request / cancel
/** Start (or report) the grace period. Idempotent. Administrators cannot be deleted from the app (SPEC §3). */
export async function requestAccountDeletion(
  db: Db,
  userId: string,
  opts: { source: DeletionSource; now?: Date } = { source: "member" },
): Promise<{ requestedAt: Date; deletesOn: Date; alreadyRequested: boolean }> {
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user || user.status === "deleted") throw new UserError("Account not found.", "not_found");
    if (user.role === "founder") {
      throw new UserError("Administrator accounts are changed from the command line, not from settings.", "founder");
    }
    if (user.deletionRequestedAt) {
      return { requestedAt: user.deletionRequestedAt, deletesOn: deletionDate(user.deletionRequestedAt), alreadyRequested: true };
    }
    await tx.update(users).set({ deletionRequestedAt: now }).where(eq(users.id, userId));
    // Nobody should join under a member who is leaving: open invitations are deleted now (their slots free up).
    await tx.delete(invites).where(and(eq(invites.issuerId, userId), eq(invites.status, "open")));
    await audit(tx, userId, "account.deletion_requested", { type: "user", id: userId }, { source: opts.source });
    return { requestedAt: now, deletesOn: deletionDate(now), alreadyRequested: false };
  });
}

/** Cancel a pending deletion. Only possible while the member can still sign in. */
export async function cancelAccountDeletion(db: Db, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user || user.status === "deleted") throw new UserError("Account not found.", "not_found");
    if (!user.deletionRequestedAt) return;
    await tx.update(users).set({ deletionRequestedAt: null, purgeFailedAt: null }).where(eq(users.id, userId));
    await audit(tx, userId, "account.deletion_cancelled", { type: "user", id: userId });
  });
}

// ---------------------------------------------------------------- purge
export type PurgeDeps = {
  /** Remove one object from storage. Must succeed when the object is already gone. */
  deleteObject: (key: string) => Promise<void>;
  /**
   * Delete one builder app from the member-apps Worker: its public files and the private source saved for edits. Must
   * succeed when the app is already gone. A failure rolls the purge back, so the run rows that name the app are still there
   * for the retry.
   */
  deleteApp: (slug: string) => Promise<void>;
  /**
   * Release what one run holds in a sandbox: its Linux user, files and processes, and its place (`settleRun`). Called for
   * the member's runs, after they are cancelled, before anything is deleted. It must leave the run without a sandbox when it
   * worked; when it could not (the provider is down), the purge fails and is retried, so a run row is never deleted while its
   * tenant is still on a shared sandbox. Without it a member who has a run in a sandbox cannot be erased.
   */
  settleRun?: (runId: string) => Promise<void>;
  /** Delete the identity provider account (Clerk user id). Must succeed when it is already gone. */
  deleteIdentity: (identityId: string) => Promise<void>;
  /**
   * Drop the Cloudflare-cached copies of these (approved) uploads once the purge has committed. Best effort: it must not
   * throw, and a failure never undoes the purge (lib/media-purge.ts).
   */
  purgeMedia?: (uploadIds: string[]) => Promise<unknown>;
  /**
   * Remove the PN GitHub App before the account can be erased. Resolve when GitHub confirms the removal or says the
   * installation is gone; throw otherwise. The connection stays disabled and queued for retry until then.
   */
  uninstallGithub?: (installationId: number) => Promise<unknown>;
};

const chunks = <T,>(items: T[], size = 500): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** Handle for the tombstone. `former_` handles are reserved in lib/identity/screening.ts so nobody can take one first. */
const tombstoneHandle = (memberNo: number) => `former_${memberNo}`;

/**
 * Everything a purge removes, inside the caller's transaction (which holds the row lock on `user`): storage objects,
 * the identity provider account, content, relationships, connected accounts, and finally the row itself becomes the
 * tombstone. Shared by the grace period purge and by an administrator deleting an account on the spot. Returns the approved
 * upload ids, which the caller drops from the Cloudflare cache once the transaction has committed.
 */
async function eraseAccount(tx: Tx, user: User, deps: PurgeDeps): Promise<string[]> {
  const userId = user.id;
  // ---- Build Weekends first: take the weekend locks and settle weekends this member voted in, since their Signals are about to go
  await lockWeekendsOf(tx, userId);
  // Marked as deleting first, so settlement ranks and pays as if this member had never entered.
  if (!user.deletionRequestedAt) await tx.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, userId));
  await settleBeforeErasure(tx, userId);
  // ---- what is being removed
  const mine = tx.select({ id: entries.id }).from(entries).where(eq(entries.authorId, userId));
  // The member's entries, plus updates other members posted under the member's projects (they belong to those timelines).
  const doomed = tx
    .select({ id: entries.id })
    .from(entries)
    .where(or(eq(entries.authorId, userId), inArray(entries.parentId, mine)));
  const doomedComments = tx
    .select({ id: comments.id })
    .from(comments)
    .where(or(inArray(comments.entryId, doomed), eq(comments.authorId, userId)));

  const survivingCommentEntries = (
    await tx
      .selectDistinct({ id: comments.entryId })
      .from(comments)
      .where(and(eq(comments.authorId, userId), notInArray(comments.entryId, doomed)))
  ).map((r) => r.id);
  const survivingSignalEntries = (
    await tx
      .select({ id: signals.entryId })
      .from(signals)
      .where(and(eq(signals.userId, userId), notInArray(signals.entryId, doomed)))
  ).map((r) => r.id);

  // ---- storage first: a failure here aborts the whole purge and leaves every row in place for the retry
  const owned = await tx.select({ id: uploads.id, status: uploads.status }).from(uploads).where(eq(uploads.ownerId, userId));
  const approvedUploadIds = owned.filter((u) => u.status === "approved").map((u) => u.id);
  const keys = owned.flatMap(({ id }) => [`${id}/full.webp`, `${id}/thumb.webp`]);
  for (const batch of chunks(keys, 8)) await Promise.all(batch.map((key) => deps.deleteObject(key)));

  // ---- the member's builder apps and their saved source, named by the slugs of their runs (edits of one app share a slug).
  // This runs before the runs are deleted below, because the rows are the only record of which apps exist. The Worker
  // keeps a tombstone for each deleted slug, so a build that is still publishing cannot bring the app back.
  // The registry (`app_slugs`) says whose an address is: two old accounts can carry run rows for one address, and the run rows of
  // the deleting account must never take down the other member's app (#4). So an address from a run is wiped only when the
  // registry names this member (or names nobody and this member's run was the first to use it, `reconcileAppSlug`). A Launch
  // Kit run's artifacts are named by its own run id, never by what its row says.
  const runRows = await tx
    .select({ id: agentRuns.id, agent: agentRuns.agent, slug: agentRuns.appSlug })
    .from(agentRuns)
    .where(eq(agentRuns.userId, userId));
  const registered = await tx.select({ slug: appSlugsTable.slug }).from(appSlugsTable).where(and(eq(appSlugsTable.userId, userId), isNull(appSlugsTable.releasedAt)));
  const ownedSlugs = new Set(registered.map((r) => r.slug));
  for (const run of runRows) {
    if (run.agent === "launch_kit" || !run.slug || ownedSlugs.has(run.slug)) continue;
    if (await reconcileAppSlug(tx, { slug: run.slug, userId, runId: run.id })) ownedSlugs.add(run.slug);
  }
  for (const slug of ownedSlugs) await deps.deleteApp(slug);
  for (const run of runRows) if (run.agent === "launch_kit") await deps.deleteApp(launchKitSlug(run.id));
  // The addresses are held for a while before anyone else can take them (lib/agents/app-slug.ts), with no link left to the member.
  await releaseAppSlugs(tx, userId);

  // ---- the identity provider account (already gone is fine)
  if (user.identityId && !user.identityId.startsWith("dev:")) await deps.deleteIdentity(user.identityId);

  // ---- moderation and notification rows that point at what is going away
  await tx
    .delete(notifications)
    .where(
      or(
        eq(notifications.userId, userId),
        eq(notifications.actorId, userId),
        inArray(notifications.entryId, doomed),
        inArray(notifications.commentId, doomedComments),
      ),
    );
  await tx
    .delete(flags)
    .where(
      or(
        and(eq(flags.targetType, "entry"), inArray(flags.targetId, doomed)),
        and(eq(flags.targetType, "comment"), inArray(flags.targetId, doomedComments)),
        and(eq(flags.targetType, "user"), eq(flags.targetId, userId)),
      ),
    );
  // Flags the member raised stay for moderation history, without their free-text.
  await tx.update(flags).set({ detail: null }).where(and(eq(flags.userId, userId), isNotNull(flags.detail)));

  // ---- comments
  await tx
    .update(entries)
    .set({ acceptedCommentId: null })
    .where(inArray(entries.acceptedCommentId, tx.select({ id: comments.id }).from(comments).where(eq(comments.authorId, userId))));
  await tx.delete(comments).where(inArray(comments.entryId, doomed));
  // A comment that other members replied to keeps its place in the thread, emptied. Others are deleted outright.
  const hasReplies = sql`exists (select 1 from comments r where r.parent_id = ${comments.id})`;
  await tx
    .update(comments)
    .set({ bodyMd: "", bodyHtml: "", deletedAt: sql`coalesce(${comments.deletedAt}, now())` })
    .where(and(eq(comments.authorId, userId), hasReplies));
  await tx.delete(comments).where(and(eq(comments.authorId, userId), sql`not ${hasReplies}`));

  // ---- entries and everything hanging off them
  await tx.delete(signals).where(inArray(signals.entryId, doomed));
  await tx.delete(bookmarks).where(inArray(bookmarks.entryId, doomed));
  await tx.delete(projectWatches).where(inArray(projectWatches.entryId, doomed));
  await tx.delete(entryCollaborators).where(inArray(entryCollaborators.entryId, doomed));
  await tx.delete(collectionItems).where(inArray(collectionItems.entryId, doomed));
  // A remix of a deleted project keeps its row and says the original is no longer available; the deleted member's own remixes go.
  await tx.delete(remixes).where(inArray(remixes.entryId, doomed));
  await tx.delete(weekendAwards).where(inArray(weekendAwards.entryId, doomed));
  await tx.delete(weekendEntries).where(or(inArray(weekendEntries.entryId, doomed), eq(weekendEntries.userId, userId)));
  await tx.update(users).set({ currentProjectId: null }).where(inArray(users.currentProjectId, doomed));
  await tx.delete(entries).where(inArray(entries.id, doomed));

  // ---- the member's own relationships and saved things
  await tx.delete(signals).where(eq(signals.userId, userId));
  await tx.delete(bookmarks).where(eq(bookmarks.userId, userId));
  await tx.delete(follows).where(or(eq(follows.followerId, userId), eq(follows.followeeId, userId)));
  await tx.delete(projectWatches).where(eq(projectWatches.userId, userId));
  await tx.delete(blocks).where(or(eq(blocks.userId, userId), eq(blocks.blockedId, userId)));
  await tx.delete(mutes).where(or(eq(mutes.userId, userId), and(eq(mutes.targetType, "user"), eq(mutes.target, userId))));
  await tx.delete(tagFollows).where(eq(tagFollows.userId, userId));
  await tx.delete(spaceMembers).where(eq(spaceMembers.userId, userId));
  await tx.delete(entryCollaborators).where(eq(entryCollaborators.userId, userId));
  await tx.update(entryCollaborators).set({ addedById: null }).where(eq(entryCollaborators.addedById, userId));
  const ownCollections = tx.select({ id: collections.id }).from(collections).where(eq(collections.ownerId, userId));
  await tx.delete(collectionItems).where(inArray(collectionItems.collectionId, ownCollections));
  await tx.delete(collections).where(eq(collections.ownerId, userId));
  await tx.delete(notificationPrefs).where(eq(notificationPrefs.userId, userId));
  await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  await tx.delete(pushOutbox).where(eq(pushOutbox.userId, userId));
  await tx.delete(verifications).where(eq(verifications.userId, userId));
  // The audit log outlives the account, but the identity changes in it hold old and new names, handles and emails.
  // Those values go; the entries stay, with what happened and when. Moderation decisions are kept as they are.
  await tx
    .update(auditLog)
    .set({ meta: {} })
    .where(
      and(
        eq(auditLog.targetType, "user"),
        eq(auditLog.targetId, userId),
        inArray(auditLog.action, ["user.name_change", "user.handle_change", "user.email_sync"]),
      ),
    );
  // Disconnecting a GitHub or ORCID account used to record its handle, keyed to the member; those rows lose it too.
  await tx.update(auditLog).set({ meta: {} }).where(and(eq(auditLog.actorId, userId), eq(auditLog.action, "verification.remove")));
  await tx.delete(domainClaims).where(eq(domainClaims.userId, userId));
  await tx.delete(nameReviews).where(eq(nameReviews.userId, userId));
  await tx.delete(appeals).where(eq(appeals.userId, userId));
  await tx.delete(rateLimits).where(sql`${rateLimits.key} like ${`%:${userId}`}`);

  // ---- counters that other members' entries show
  for (const ids of chunks(survivingCommentEntries)) {
    await tx
      .update(entries)
      .set({ commentCount: sql`(select count(*)::int from comments c where c.entry_id = ${entries.id} and c.deleted_at is null)` })
      .where(inArray(entries.id, ids));
  }
  for (const ids of chunks(survivingSignalEntries)) {
    await tx
      .update(entries)
      .set({ signalCount: sql`(select count(*)::int from signals s where s.entry_id = ${entries.id})` })
      .where(inArray(entries.id, ids));
  }

  // ---- invitations: open ones are deleted, private notes and mailboxes are cleared, lineage ids stay
  await tx.delete(invites).where(and(eq(invites.issuerId, userId), eq(invites.status, "open")));
  await tx.update(invites).set({ note: null }).where(and(eq(invites.issuerId, userId), isNotNull(invites.note)));
  await tx.update(invites).set({ boundEmail: null, reservedEmail: null }).where(eq(invites.redeemedById, userId));

  // ---- builder agents: runs, their events, the per-call audit rows and the usage ledger (the apps themselves went above)
  // A run row that still names a sandbox is the only record of a tenant on it, so none may go before its tenant has been
  // removed (`releaseRuns`, before the transaction). A run started in between makes this fail, and the retry releases it.
  const [{ stillHeld }] = await tx
    .select({ stillHeld: count() })
    .from(agentRuns)
    .where(and(eq(agentRuns.userId, userId), isNotNull(agentRuns.sandboxRowId)));
  if (stillHeld > 0) throw new Error("A build of this account still holds a place in a sandbox, so the account was not erased. It is retried.");
  const runIds = tx.select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.userId, userId));
  await tx.delete(agentEvents).where(inArray(agentEvents.runId, runIds));
  await tx.delete(agentEventBatches).where(inArray(agentEventBatches.runId, runIds));
  await tx.delete(agentRequests).where(eq(agentRequests.userId, userId));
  await tx.delete(agentAuthorizations).where(eq(agentAuthorizations.userId, userId));
  await tx.delete(agentRuns).where(eq(agentRuns.userId, userId));
  await tx.delete(usageLedger).where(eq(usageLedger.userId, userId));

  // ---- Build Weekends: the member's places go, rooms left empty go, and the weekends they scheduled lose the pointer to them
  await tx.delete(weekendMembers).where(eq(weekendMembers.userId, userId));
  await tx.delete(weekendRooms).where(sql`${weekendRooms.id} not in (select room_id from weekend_members where room_id is not null)`);
  await tx.update(weekendRooms).set({ createdBy: null }).where(eq(weekendRooms.createdBy, userId));
  await tx.update(buildWeekends).set({ createdBy: null }).where(eq(buildWeekends.createdBy, userId));

  // ---- uploads (objects were removed above)
  await tx.delete(uploads).where(eq(uploads.ownerId, userId));

  // ---- nobody invited by this member: the row and the invitation it came from go, which returns the inviter's slot
  const [{ invitees }] = await tx.select({ invitees: count() }).from(users).where(eq(users.invitedById, userId));
  if (invitees === 0) {
    await removeLeaf(tx, user);
    return approvedUploadIds;
  }

  // ---- tombstone
  await tx
    .update(users)
    .set({
      status: "deleted",
      role: "member",
      identityId: null,
      email: `deleted+${userId}@invalid.local`,
      handle: tombstoneHandle(user.memberNo),
      legalName: "Former member",
      nameStatus: "unchecked",
      nameChangedAt: null,
      bio: null,
      location: null,
      pronouns: null,
      links: [],
      avatarUploadId: null,
      currentProjectId: null,
      extraSlots: 0,
      lastSeenAt: null,
    })
    .where(eq(users.id, userId));
  return approvedUploadIds;
}

/**
 * Remove a member nobody was invited by, along with the invitation they joined with. Walks up the lineage: a
 * "Former member" left standing only for this member has nobody below it anymore, so it goes too.
 */
async function removeLeaf(tx: Tx, member: Pick<User, "id" | "invitedById">): Promise<void> {
  let current: Pick<User, "id" | "invitedById"> | undefined = member;
  while (current) {
    await tx.delete(invites).where(or(eq(invites.redeemedById, current.id), eq(invites.issuerId, current.id)));
    await tx.delete(slotGrants).where(eq(slotGrants.userId, current.id));
    await tx.delete(users).where(eq(users.id, current.id));
    if (!current.invitedById) return;
    const [parent] = await tx
      .select({ id: users.id, invitedById: users.invitedById })
      .from(users)
      .where(
        and(
          eq(users.id, current.invitedById),
          eq(users.status, "deleted"),
          sql`not exists (select 1 from users c where c.invited_by_id = ${users.id})`,
        ),
      );
    current = parent;
  }
}

/**
 * One-off cleanup (scripts/prune-tombstones.ts) for "Former member" rows left by deletions made before leaf rows were
 * erased: every deleted member nobody was invited by goes, along with the invitation it joined with, and so does any
 * tombstone above it that is left with nobody below. Returns how many rows were removed.
 */
export async function pruneLeafTombstones(db: Db): Promise<number> {
  return db.transaction(async (tx) => {
    const leaves = await tx
      .select({ id: users.id, invitedById: users.invitedById })
      .from(users)
      .where(and(eq(users.status, "deleted"), sql`not exists (select 1 from users c where c.invited_by_id = ${users.id})`));
    const [{ before }] = await tx.select({ before: count() }).from(users);
    for (const leaf of leaves) await removeLeaf(tx, leaf);
    const [{ after }] = await tx.select({ after: count() }).from(users);
    return before - after;
  });
}

/**
 * Stops the member's unfinished runs and releases every sandbox place they hold through the provider, before the erasure
 * starts. Runs outside the erasure's transaction because settling talks to the provider and uses its own transactions.
 * A failure leaves the account in place for the retry.
 */
async function releaseRuns(db: Db, userId: string, deps: PurgeDeps): Promise<void> {
  await db
    .update(agentRuns)
    .set({ status: "cancelled", error: "This build was stopped because the account is being deleted.", finishedAt: new Date() })
    .where(and(eq(agentRuns.userId, userId), inArray(agentRuns.status, ["queued", "running", "needs_input"])));
  const held = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.userId, userId), isNotNull(agentRuns.sandboxRowId)));
  for (const { id } of held) await deps.settleRun?.(id);
}

async function eraseAfterRevocation<T>(
  db: Db,
  userId: string,
  deps: PurgeDeps,
  eligible: (user: User | undefined) => user is User,
  erase: (tx: Tx, user: User) => Promise<{ value: T; approvedUploadIds: string[] }>,
): Promise<T | undefined> {
  const check = async (tx: Tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!eligible(user)) return { kind: "skipped" as const };
    const id = await lockMemberInstallation(tx, userId);
    if (id === null) return { kind: "ready" as const, user };
    await queueRevocation(tx, id);
    return { kind: "revoke" as const, id };
  };
  const pending = () => new UserError("GitHub access has not been removed yet. The account was not deleted. Try again later.", "unavailable");
  let checkResult = await db.transaction(check);
  if (checkResult.kind === "revoke") {
    if (!deps.uninstallGithub || !(await settleRevocation(db, checkResult.id, deps.uninstallGithub))) throw pending();
    checkResult = await db.transaction(check);
  }
  if (checkResult.kind === "revoke") throw pending();
  if (checkResult.kind === "skipped") return;

  await releaseRuns(db, userId, deps);
  const result = await db.transaction(async (tx) => {
    const current = await check(tx);
    if (current.kind !== "ready") return current;
    return { kind: "erased" as const, ...await erase(tx, current.user) };
  });
  if (result.kind === "revoke") throw pending();
  if (result.kind === "skipped") return;
  if (result.approvedUploadIds.length > 0) {
    try {
      await deps.purgeMedia?.(result.approvedUploadIds);
    } catch (err) {
      console.error("media cache purge failed", err);
    }
  }
  return result.value;
}

/** Purge one due account. A failure leaves it for maintenance to retry; "skipped" means it is no longer due. */
export async function purgeAccount(db: Db, userId: string, deps: PurgeDeps, now = new Date()): Promise<"purged" | "skipped"> {
  const result = await eraseAfterRevocation(db, userId, deps, (user): user is User =>
    Boolean(user && user.status !== "deleted" && user.role !== "founder" && user.deletionRequestedAt && deletionDate(user.deletionRequestedAt) <= now),
  async (tx, user) => {
    const approvedUploadIds = await eraseAccount(tx, user, deps);
    await audit(tx, null, "account.purged", { type: "user", id: userId }, { memberNo: user.memberNo });
    return { value: "purged" as const, approvedUploadIds };
  });
  return result ?? "skipped";
}

export type AdministratorDeletion = {
  /** Connected accounts that were let go and can now be linked to another account: "GitHub", "ORCID", "Domain". */
  released: string[];
};

const PROVIDER_NAME: Record<string, string> = { github: "GitHub", orcid: "ORCID", domain: "Domain" };

/**
 * An administrator deletes a member's account on the spot, with no grace period (someone made two accounts and asked for one to
 * be erased, for example). It is the same erasure as the grace period purge: the content, uploads, relationships and the
 * sign-in identity go, and every connected GitHub, ORCID and domain is released so the person can link it to another
 * account. The row is removed entirely unless the member invited someone, in which case it stays as the "Former member" tombstone that keeps the invite lineage intact.
 *
 * Administrators only (re-checked here), never on yourself or on another administrator, and not on an account that is already
 * deleted. GitHub removal must be confirmed before erasure. If it is unavailable, maintenance retries the removal and
 * an administrator can retry erasure. A failure in storage or the identity provider rolls the database erasure back.
 */
export async function deleteAccountNow(db: Db, actorId: string, targetId: string, deps: PurgeDeps): Promise<AdministratorDeletion> {
  const actor = await loadActor(db, actorId, "founder");
  const result = await eraseAfterRevocation(db, targetId, deps, (target): target is User => {
    if (!target) throw new UserError("That member doesn’t exist.", "not_found");
    if (target.status === "deleted") throw new UserError("This account is already deleted.", "invalid");
    assertCanActOnMember(actor, target);
    return true;
  }, async (tx, target) => {
    const providers = await tx.select({ provider: verifications.provider }).from(verifications).where(eq(verifications.userId, targetId));
    const approvedUploadIds = await eraseAccount(tx, target, deps);
    await audit(tx, actor.id, "account.delete", { type: "user", id: targetId }, { memberNo: target.memberNo });
    return { value: { released: [...new Set(providers.map((v) => PROVIDER_NAME[v.provider] ?? v.provider))] }, approvedUploadIds };
  });
  return result!;
}

/**
 * Accounts whose grace period is over, oldest request first. An account whose last purge failed counts from that failure
 * instead, so it queues behind the ones that have not been tried, and a few stuck accounts cannot be the only ones every
 * pass looks at.
 */
export async function listDueAccounts(db: Db, now = new Date(), limit = 5): Promise<string[]> {
  const cutoff = new Date(now.getTime() - GRACE_MS);
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(ne(users.status, "deleted"), ne(users.role, "founder"), isNotNull(users.deletionRequestedAt), lte(users.deletionRequestedAt, cutoff)))
    .orderBy(sql`coalesce(${users.purgeFailedAt}, ${users.deletionRequestedAt})`, users.id)
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Maintenance step: purge due accounts, a few per run so one slow account cannot starve the rest of the job. */
export async function purgeDueAccounts(
  db: Db,
  deps: PurgeDeps,
  opts: { now?: Date; limit?: number } = {},
): Promise<{ purged: number; failed: number }> {
  let purged = 0;
  let failed = 0;
  for (const id of await listDueAccounts(db, opts.now, opts.limit)) {
    try {
      if ((await purgeAccount(db, id, deps, opts.now)) === "purged") purged++;
    } catch (err) {
      failed++;
      console.error("account purge failed", id, err);
      await db.update(users).set({ purgeFailedAt: opts.now ?? new Date() }).where(eq(users.id, id)).catch(() => undefined);
    }
  }
  return { purged, failed };
}
