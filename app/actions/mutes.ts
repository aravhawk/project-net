"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { searchTags } from "@/lib/feed/queries";
import { muteMember, muteTag, unmuteMember, unmuteTag } from "@/lib/social/mutes";
import { followTag, unfollowTag } from "@/lib/social/tags";

const id = z.uuid();
const tagText = z.string().max(80);

function fresh() {
  revalidatePath("/home");
  revalidatePath("/search");
  revalidatePath("/notifications");
  revalidatePath("/settings", "layout");
  revalidatePath("/u/[handle]", "page");
  revalidatePath("/s/[slug]", "page");
}

export async function followTagAction(tag: string, on: boolean) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const t = tagText.parse(tag);
    const db = await getDb();
    await rateLimit(db, "social", viewer.id);
    if (on) await followTag(db, viewer.id, t);
    else await unfollowTag(db, viewer.id, t);
    fresh();
  });
}

export async function muteTagAction(tag: string, on: boolean) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const t = tagText.parse(tag);
    const db = await getDb();
    await rateLimit(db, "social", viewer.id);
    const clean = on ? await muteTag(db, viewer.id, t) : await unmuteTag(db, viewer.id, t);
    fresh();
    return clean;
  });
}

export async function muteMemberAction(targetId: string, on: boolean) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const target = id.parse(targetId);
    const db = await getDb();
    await rateLimit(db, "social", viewer.id);
    if (on) await muteMember(db, viewer.id, target);
    else await unmuteMember(db, viewer.id, target);
    fresh();
  });
}

/** As-you-type tag suggestions for the search box. */
export async function suggestTagsAction(query: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const q = z.string().max(60).parse(query);
    return searchTags(await getDb(), { id: viewer.id, staff: isStaff(viewer) }, q, 6);
  });
}
