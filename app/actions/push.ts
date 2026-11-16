"use server";

import { headers } from "next/headers";
import { getViewer, requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult, UserError, type ActionResult } from "@/lib/errors";
import { pushConfig } from "@/lib/push/config";
import { deletePushSubscription, isOwnPushSubscription, savePushSubscription } from "@/lib/push/subscriptions";
import { pushEndpointInput, pushSubscriptionInput } from "@/lib/push/validation";
import { rateLimit } from "@/lib/rate-limit";

/** Settings > Preferences > Push notifications: register this browser's subscription (`subscription.toJSON()`). */
export async function subscribePushAction(subscription: unknown): Promise<ActionResult> {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    if (!pushConfig()) throw new UserError("Push notifications are not available on this site.", "push_off");
    const parsed = pushSubscriptionInput.safeParse(subscription);
    if (!parsed.success) throw new UserError("This browser’s push service is not supported.", "invalid_subscription");
    const db = await getDb();
    await rateLimit(db, "push", viewer.id);
    await savePushSubscription(db, viewer.id, parsed.data, (await headers()).get("user-agent"));
    return undefined;
  });
}

/**
 * Forget this browser. Also called on sign out, including from /suspended and /account/deletion, so it uses getViewer
 * (no redirect) instead of requireActiveMember: removing your own device is always allowed. Signed out, it does nothing.
 */
export async function unsubscribePushAction(endpoint: unknown): Promise<ActionResult> {
  const viewer = await getViewer();
  return toResult(async () => {
    const parsed = pushEndpointInput.safeParse(endpoint);
    if (viewer && parsed.success) await deletePushSubscription(await getDb(), viewer.id, parsed.data);
    return undefined;
  });
}

/** Whether this browser's subscription belongs to the viewer, so Settings shows "on" only for their own device. */
export async function pushStatusAction(endpoint: unknown): Promise<ActionResult<{ mine: boolean }>> {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const parsed = pushEndpointInput.safeParse(endpoint);
    if (!parsed.success) return { mine: false };
    return { mine: await isOwnPushSubscription(await getDb(), viewer.id, parsed.data) };
  });
}
