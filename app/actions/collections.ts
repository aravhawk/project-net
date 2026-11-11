"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import {
  addToCollection,
  createCollection,
  deleteCollection,
  listCollectionChoices,
  removeFromCollection,
  updateCollection,
} from "@/lib/collections/service";
import type { CreateCollectionInput, UpdateCollectionInput } from "@/lib/collections/validation";

const id = z.uuid();

function fresh(collectionId?: string) {
  revalidatePath("/saved");
  if (collectionId) revalidatePath(`/saved/c/${collectionId}`);
  revalidatePath("/u/[handle]", "page");
}

/** Collections the member owns, with whether each already holds the entry. Feeds the "Add to collection" popover. */
export async function listCollectionChoicesAction(entryId: string) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  return toResult(async () => listCollectionChoices(await getDb(), viewer.id, eid));
}

export async function createCollectionAction(input: CreateCollectionInput) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const db = await getDb();
    await rateLimit(db, "collection", viewer.id);
    const res = await createCollection(db, viewer.id, input);
    fresh();
    return res;
  });
}

/** Create a private collection and put the entry in it, from the popover's inline field. */
export async function createCollectionWithEntryAction(entryId: string, name: string) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  return toResult(async () => {
    const db = await getDb();
    await rateLimit(db, "collection", viewer.id);
    const created = await createCollection(db, viewer.id, { name, visibility: "private" });
    try {
      await addToCollection(db, { id: viewer.id, staff: isStaff(viewer) }, created.id, eid);
    } catch (err) {
      await deleteCollection(db, viewer.id, created.id);
      throw err;
    }
    fresh(created.id);
    return created;
  });
}

export async function updateCollectionAction(collectionId: string, input: UpdateCollectionInput) {
  const viewer = await requireActiveMember();
  const cid = id.parse(collectionId);
  return toResult(async () => {
    await updateCollection(await getDb(), viewer.id, cid, input);
    fresh(cid);
  });
}

export async function deleteCollectionAction(collectionId: string) {
  const viewer = await requireActiveMember();
  const cid = id.parse(collectionId);
  return toResult(async () => {
    await deleteCollection(await getDb(), viewer.id, cid);
    fresh(cid);
  });
}

/**
 * Tick or untick an entry in a collection. `refresh: false` keeps the page that called it as it is, which the
 * collection page needs so a removed entry stays on screen with its Undo until the member leaves.
 */
export async function setCollectionEntryAction(collectionId: string, entryId: string, on: boolean, refresh = true) {
  const viewer = await requireActiveMember();
  const cid = id.parse(collectionId);
  const eid = id.parse(entryId);
  const flag = z.boolean().parse(on);
  return toResult(async () => {
    const db = await getDb();
    if (flag) await addToCollection(db, { id: viewer.id, staff: isStaff(viewer) }, cid, eid);
    else await removeFromCollection(db, viewer.id, cid, eid);
    if (refresh) fresh(cid);
  });
}
