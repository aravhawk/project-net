import "server-only";
import { eq } from "drizzle-orm";
import { after } from "next/server";
import type { DbOrTx } from "@/lib/db";
import { getDb } from "@/lib/db";
import { pushOutbox, pushSubscriptions } from "@/lib/db/schema";
import { pushConfig } from "./config";
import { deliverPushes } from "./deliver";

/**
 * Called by notify(), usually inside the caller's transaction. It never sends anything itself: it writes an outbox row
 * (rolled back with the transaction, so nothing is pushed for an action that failed) and asks Next.js to run the sender
 * once the response is finished, by which time the transaction has committed. Outside a request (scripts, tests) and
 * whenever the function is stopped before that runs, the maintenance cron picks the row up within ten minutes.
 */
export async function queuePush(db: DbOrTx, notificationId: string, userId: string, schedule: (id: string) => void = scheduleDelivery) {
  if (!pushConfig()) return;
  const [device] = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).limit(1);
  if (!device) return;
  await db.insert(pushOutbox).values({ notificationId, userId }).onConflictDoNothing();
  schedule(notificationId);
}

function scheduleDelivery(notificationId: string) {
  try {
    after(async () => {
      try {
        await deliverPushes(await getDb(), { notificationIds: [notificationId] });
      } catch (err) {
        console.error("push delivery failed; the maintenance cron will retry", err);
      }
    });
  } catch {
    // Not inside a request: left to the cron.
  }
}
