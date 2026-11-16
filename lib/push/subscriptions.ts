import "server-only";
import { and, asc, desc, eq, notInArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { pushSubscriptions } from "@/lib/db/schema";
import { MAX_PUSH_DEVICES } from "./limits";
import type { PushSubscriptionInput } from "./validation";

/** A coarse, human name for the device, from the User-Agent header. Only for the member's own data export. */
export function deviceLabel(userAgent: string | null | undefined): string | null {
  const ua = userAgent ?? "";
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /SamsungBrowser\//.test(ua)
      ? "Samsung Internet"
      : /OPR\//.test(ua)
        ? "Opera"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : "A browser";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(ua)
            ? "Mac"
            : /CrOS/.test(ua)
              ? "ChromeOS"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  return os ? `${browser} on ${os}` : browser;
}

/**
 * Register this browser for the member. The endpoint is unique: a browser profile receives one member's notifications,
 * so subscribing moves it to whoever asked last. Beyond MAX_PUSH_DEVICES the least recently used device is dropped.
 */
export async function savePushSubscription(db: Db, userId: string, input: PushSubscriptionInput, userAgent?: string | null) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(pushSubscriptions)
      .values({ userId, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, label: deviceLabel(userAgent) })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          userId,
          p256dh: input.keys.p256dh,
          auth: input.keys.auth,
          label: deviceLabel(userAgent),
          // A device that moved to another member starts over.
          createdAt: sql`case when ${pushSubscriptions.userId} = ${userId} then ${pushSubscriptions.createdAt} else now() end`,
          lastSuccessAt: sql`case when ${pushSubscriptions.userId} = ${userId} then ${pushSubscriptions.lastSuccessAt} else null end`,
        },
      })
      .returning({ id: pushSubscriptions.id });

    const keep = await tx
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(sql`${pushSubscriptions.id} = ${row.id} desc`, desc(sql`coalesce(${pushSubscriptions.lastSuccessAt}, ${pushSubscriptions.createdAt})`), asc(pushSubscriptions.id))
      .limit(MAX_PUSH_DEVICES);
    await tx.delete(pushSubscriptions).where(
      and(
        eq(pushSubscriptions.userId, userId),
        notInArray(
          pushSubscriptions.id,
          keep.map((k) => k.id),
        ),
      ),
    );
    return { id: row.id };
  });
}

/** Forget this browser. Only the member's own row; someone else's endpoint is left alone. */
export async function deletePushSubscription(db: DbOrTx, userId: string, endpoint: string) {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

/** Whether this browser's subscription is registered to the member (another member may have used the browser last). */
export async function isOwnPushSubscription(db: DbOrTx, userId: string, endpoint: string) {
  const [row] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .limit(1);
  return Boolean(row);
}

/** Devices for the data export: label and dates only, never the endpoint or keys. */
export async function listPushDevices(db: DbOrTx, userId: string) {
  return db
    .select({ label: pushSubscriptions.label, createdAt: pushSubscriptions.createdAt, lastSuccessAt: pushSubscriptions.lastSuccessAt })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(asc(pushSubscriptions.createdAt));
}
