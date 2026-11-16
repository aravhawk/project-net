"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { followMember, unfollowMember } from "@/lib/social/follows";
import { blockMember, unblockMember } from "@/lib/social/blocks";

const id = z.uuid();

export async function followAction(targetId: string, on: boolean) {
  const viewer = await requireActiveMember();
  const res = await toResult(async () => {
    const target = id.parse(targetId);
    const db = await getDb();
    if (on) await followMember(db, viewer.id, target);
    else await unfollowMember(db, viewer.id, target);
  });
  if (res.ok) {
    revalidatePath("/u/[handle]", "page");
    revalidatePath("/home");
  }
  return res;
}

export async function blockAction(targetId: string, on: boolean) {
  const viewer = await requireActiveMember();
  const res = await toResult(async () => {
    const target = id.parse(targetId);
    const db = await getDb();
    await rateLimit(db, "social", viewer.id);
    if (on) await blockMember(db, viewer.id, target);
    else await unblockMember(db, viewer.id, target);
  });
  if (res.ok) {
    revalidatePath("/u/[handle]", "page");
    revalidatePath("/home");
    revalidatePath("/tags/[tag]", "page");
  }
  return res;
}
