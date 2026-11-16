import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { bookmarks, collectionItems, collections, entries, users, verifications, type Collection } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { isBlockedEitherWay } from "@/lib/entries/mentions";
import { visibleEntries, type FeedViewer } from "@/lib/feed/queries";
import {
  COLLECTION_LIMITS,
  createCollectionInput,
  firstIssue,
  updateCollectionInput,
  type CollectionVisibility,
  type CreateCollectionInput,
  type UpdateCollectionInput,
} from "./validation";

/**
 * Collections (SPEC 4.3): named groups of entries a member keeps. Private ones are for the owner only, "members"
 * ones can be read by any active member who is not in a block relationship with the owner. Collections are separate
 * from bookmarks: a bookmark is a one tap save, a collection is a curated list.
 */

export type CollectionSummary = {
  id: string;
  ownerId: string;
  name: string;
  description: string | null;
  visibility: CollectionVisibility;
  /** Entries in the collection that still exist (not deleted). */
  itemCount: number;
  updatedAt: Date;
};

const itemCount = sql<number>`(select count(*) from ${collectionItems} ci inner join ${entries} e on e.id = ci.entry_id where ci.collection_id = "collections"."id" and e.deleted_at is null)`.mapWith(
  Number,
);

const summaryColumns = {
  id: collections.id,
  ownerId: collections.ownerId,
  name: collections.name,
  description: collections.description,
  visibility: collections.visibility,
  itemCount,
  updatedAt: collections.updatedAt,
};

async function loadOwned(db: DbOrTx, ownerId: string, id: string): Promise<Collection> {
  const [row] = await db
    .select()
    .from(collections)
    .where(and(eq(collections.id, id), eq(collections.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new UserError("This collection isn’t available.", "not_found");
  return row;
}

async function requireUniqueName(db: DbOrTx, ownerId: string, name: string, exceptId?: string) {
  const rows = await db
    .select({ id: collections.id })
    .from(collections)
    .where(and(eq(collections.ownerId, ownerId), sql`lower(${collections.name}) = lower(${name})`));
  if (rows.some((r) => r.id !== exceptId)) throw new UserError("You already have a collection with that name.", "duplicate");
}

export async function createCollection(db: Db, ownerId: string, raw: CreateCollectionInput): Promise<{ id: string }> {
  const parsed = createCollectionInput.safeParse(raw);
  if (!parsed.success) throw new UserError(firstIssue(parsed.error), "validation");
  const input = parsed.data;

  const [{ n }] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(collections)
    .where(eq(collections.ownerId, ownerId));
  if (n >= COLLECTION_LIMITS.perMember) {
    throw new UserError(`You can keep up to ${COLLECTION_LIMITS.perMember} collections. Delete one to make room.`, "limit");
  }
  await requireUniqueName(db, ownerId, input.name);
  const [row] = await db
    .insert(collections)
    .values({ ownerId, name: input.name, description: input.description, visibility: input.visibility })
    .returning({ id: collections.id });
  return row;
}

/** Rename, describe, or change visibility. Only the fields passed change. */
export async function updateCollection(db: Db, ownerId: string, id: string, raw: UpdateCollectionInput) {
  const parsed = updateCollectionInput.safeParse(raw);
  if (!parsed.success) throw new UserError(firstIssue(parsed.error), "validation");
  const input = parsed.data;
  const existing = await loadOwned(db, ownerId, id);
  if (input.name !== undefined && input.name.toLowerCase() !== existing.name.toLowerCase()) {
    await requireUniqueName(db, ownerId, input.name, existing.id);
  }
  await db
    .update(collections)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
      updatedAt: new Date(),
    })
    .where(eq(collections.id, existing.id));
}

export async function deleteCollection(db: Db, ownerId: string, id: string) {
  const existing = await loadOwned(db, ownerId, id);
  await db.transaction(async (tx) => {
    await tx.delete(collectionItems).where(eq(collectionItems.collectionId, existing.id));
    await tx.delete(collections).where(eq(collections.id, existing.id));
  });
}

/** Add an entry the owner can see. Idempotent. */
export async function addToCollection(db: Db, viewer: FeedViewer, collectionId: string, entryId: string) {
  const collection = await loadOwned(db, viewer.id, collectionId);
  const [entry] = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.id, entryId), visibleEntries(viewer)))
    .limit(1);
  if (!entry) throw new UserError("This entry is no longer available.", "not_found");

  const [{ n }] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(collectionItems)
    .where(eq(collectionItems.collectionId, collection.id));
  const inserted = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ e: collectionItems.entryId })
      .from(collectionItems)
      .where(and(eq(collectionItems.collectionId, collection.id), eq(collectionItems.entryId, entry.id)))
      .limit(1);
    if (existing) return false;
    if (n >= COLLECTION_LIMITS.perCollection) {
      throw new UserError(`A collection can hold up to ${COLLECTION_LIMITS.perCollection} entries.`, "limit");
    }
    await tx.insert(collectionItems).values({ collectionId: collection.id, entryId: entry.id }).onConflictDoNothing();
    await tx.update(collections).set({ updatedAt: new Date() }).where(eq(collections.id, collection.id));
    return true;
  });
  return { added: inserted };
}

/** Remove an entry. Idempotent. Works for entries that have since been deleted or hidden. */
export async function removeFromCollection(db: Db, ownerId: string, collectionId: string, entryId: string) {
  const collection = await loadOwned(db, ownerId, collectionId);
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(collectionItems)
      .where(and(eq(collectionItems.collectionId, collection.id), eq(collectionItems.entryId, entryId)))
      .returning({ e: collectionItems.entryId });
    if (removed.length) await tx.update(collections).set({ updatedAt: new Date() }).where(eq(collections.id, collection.id));
  });
}

/** The owner's collections, most recently changed first. */
export async function listMyCollections(db: DbOrTx, ownerId: string): Promise<CollectionSummary[]> {
  return db
    .select(summaryColumns)
    .from(collections)
    .where(eq(collections.ownerId, ownerId))
    .orderBy(desc(collections.updatedAt), desc(collections.id));
}

export type CollectionChoice = { id: string; name: string; visibility: CollectionVisibility; has: boolean };

/** For the "Add to collection" popover: every collection the viewer owns, and whether it already holds the entry. */
export async function listCollectionChoices(db: DbOrTx, ownerId: string, entryId: string): Promise<CollectionChoice[]> {
  const rows = await db
    .select({
      id: collections.id,
      name: collections.name,
      visibility: collections.visibility,
      has: sql<boolean>`exists (select 1 from ${collectionItems} ci where ci.collection_id = "collections"."id" and ci.entry_id = ${entryId}::uuid)`,
    })
    .from(collections)
    .where(eq(collections.ownerId, ownerId))
    .orderBy(desc(collections.updatedAt), desc(collections.id));
  return rows.map((r) => ({ ...r, has: Boolean(r.has) }));
}

export type ViewableCollection = CollectionSummary & {
  owner: { id: string; handle: string; legalName: string; verified: boolean };
  isOwner: boolean;
};

/**
 * A collection as seen by `viewer`: the owner always, anyone else only when it is shared with members and the
 * owner is an active member in no block relationship with the viewer. Otherwise null (render as not found).
 */
export async function getViewableCollection(db: DbOrTx, viewer: FeedViewer, id: string): Promise<ViewableCollection | null> {
  const [row] = await db
    .select({
      ...summaryColumns,
      handle: users.handle,
      legalName: users.legalName,
      ownerStatus: users.status,
      ownerVerified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
    })
    .from(collections)
    .innerJoin(users, eq(users.id, collections.ownerId))
    .where(eq(collections.id, id))
    .limit(1);
  if (!row) return null;
  const isOwner = row.ownerId === viewer.id;
  if (!isOwner) {
    if (row.visibility !== "members" || row.ownerStatus !== "active") return null;
    if (await isBlockedEitherWay(db, viewer.id, row.ownerId)) return null;
  }
  const { handle, legalName, ownerStatus, ownerVerified, ...summary } = row;
  void ownerStatus;
  return { ...summary, owner: { id: row.ownerId, handle, legalName, verified: Boolean(ownerVerified) }, isOwner };
}

/** Collections a member shares with the network (for their profile). Empty when the viewer cannot see the member. */
export async function listMemberCollections(db: DbOrTx, viewer: FeedViewer, ownerId: string, limit = 12): Promise<CollectionSummary[]> {
  if (ownerId !== viewer.id) {
    const [owner] = await db.select({ status: users.status }).from(users).where(eq(users.id, ownerId)).limit(1);
    if (!owner || owner.status !== "active") return [];
    if (await isBlockedEitherWay(db, viewer.id, ownerId)) return [];
  }
  return db
    .select(summaryColumns)
    .from(collections)
    .where(and(eq(collections.ownerId, ownerId), eq(collections.visibility, "members")))
    .orderBy(desc(collections.updatedAt), desc(collections.id))
    .limit(Math.min(limit, 50));
}

/**
 * The collections a member shares with members, found by handle and with no visibility checks. Only for
 * getProfileCollections, which reads this alongside the profile and applies listMemberCollections' rule to it.
 */
export async function listSharedCollectionsByHandle(db: DbOrTx, handle: string, limit = 12): Promise<CollectionSummary[]> {
  return db
    .select(summaryColumns)
    .from(collections)
    .innerJoin(users, eq(users.id, collections.ownerId))
    .where(and(eq(users.handle, handle.toLowerCase()), eq(collections.visibility, "members")))
    .orderBy(desc(collections.updatedAt), desc(collections.id))
    .limit(Math.min(limit, 50));
}

/** How many saved entries the viewer can still see (for the "All saved" row). */
export async function countSaved(db: DbOrTx, viewer: FeedViewer): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(bookmarks)
    .innerJoin(entries, eq(entries.id, bookmarks.entryId))
    .where(and(eq(bookmarks.userId, viewer.id), visibleEntries(viewer)));
  return row?.n ?? 0;
}
