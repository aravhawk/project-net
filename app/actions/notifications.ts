"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { markAllRead, markRead } from "@/lib/notifications/queries";

const ids = z.array(z.uuid()).max(100);

/** Called shortly after the page renders, so rows stay highlighted long enough to be noticed. */
export async function markSeenAction(notificationIds: string[]) {
  const viewer = await requireActiveMember();
  const res = await toResult(async () => markRead(await getDb(), viewer.id, ids.parse(notificationIds)));
  if (res.ok) revalidatePath("/notifications");
  return res;
}

/**
 * The same, for a notification that was clicked. It does not revalidate: the click also starts a navigation, which
 * discards this action's result, and a discarded action that revalidated makes the router render the page just
 * reached a second time. /notifications is rendered fresh on the next visit anyway, and the row clears itself.
 */
export async function markOpenedAction(notificationIds: string[]) {
  const viewer = await requireActiveMember();
  return toResult(async () => markRead(await getDb(), viewer.id, ids.parse(notificationIds)));
}

export async function markAllReadAction() {
  const viewer = await requireActiveMember();
  await markAllRead(await getDb(), viewer.id);
  revalidatePath("/notifications");
}
