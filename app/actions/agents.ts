"use server";

import { revalidatePath } from "next/cache";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult } from "@/lib/errors";
import { setLifetimeTokensHidden } from "@/lib/agents/usage-summary";

/** Settings > Usage: show or hide the lifetime token count on the member's public profile. */
export async function setLifetimeTokensHiddenAction(hidden: boolean) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    await setLifetimeTokensHidden(await getDb(), viewer.id, hidden === true);
    revalidatePath("/settings/usage");
    revalidatePath(`/u/${viewer.handle}`);
  });
}
