"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { joinSpace, leaveSpace } from "@/lib/spaces/service";

const id = z.uuid();

function refresh() {
  revalidatePath("/spaces");
  revalidatePath("/s/[slug]", "page");
  revalidatePath("/home");
}

export async function joinSpaceAction(spaceId: string) {
  const viewer = await requireActiveMember();
  const res = await toResult(async () => joinSpace(await getDb(), viewer.id, id.parse(spaceId)));
  if (res.ok) refresh();
  return res;
}

export async function leaveSpaceAction(spaceId: string) {
  const viewer = await requireActiveMember();
  const res = await toResult(async () => leaveSpace(await getDb(), viewer.id, id.parse(spaceId)));
  if (res.ok) refresh();
  return res;
}
