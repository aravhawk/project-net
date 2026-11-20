import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { bookmarks, entries, notifications, signals } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { settleBeforeWithdrawal } from "@/lib/agents/weekends";

async function visibleEntry(db: Db, entryId: string) {
  const [e] = await db
    .select({ id: entries.id, authorId: entries.authorId })
    .from(entries)
    .where(and(eq(entries.id, entryId), isNull(entries.deletedAt), isNull(entries.hiddenAt)))
    .limit(1);
  if (!e) throw new UserError("This entry is no longer available.", "not_found");
  return e;
}

/** A withdrawn signal takes its notification with it, so signalling again never stacks a second one. */
async function withdrawSignalNotice(tx: DbOrTx, authorId: string, actorId: string, entryId: string) {
  await tx
    .delete(notifications)
    .where(
      and(
        eq(notifications.userId, authorId),
        eq(notifications.type, "signal"),
        eq(notifications.actorId, actorId),
        eq(notifications.entryId, entryId),
      ),
    );
}

/** Idempotent set of the viewer's signal. Returns the new count. */
export async function setSignal(db: Db, userId: string, entryId: string, on: boolean, now = new Date()) {
  const entry = await visibleEntry(db, entryId);
  return db.transaction(async (tx) => {
    if (on) {
      const inserted = await tx.insert(signals).values({ entryId, userId }).onConflictDoNothing().returning();
      if (inserted.length) {
        await withdrawSignalNotice(tx, entry.authorId, userId, entryId);
        await tx.update(entries).set({ signalCount: sql`${entries.signalCount} + 1` }).where(eq(entries.id, entryId));
        await notify(tx, { userId: entry.authorId, type: "signal", actorId: userId, entryId });
      }
    } else {
      await settleBeforeWithdrawal(tx, entryId, now);
      const removed = await tx
        .delete(signals)
        .where(and(eq(signals.entryId, entryId), eq(signals.userId, userId)))
        .returning();
      if (removed.length) {
        await withdrawSignalNotice(tx, entry.authorId, userId, entryId);
        await tx
          .update(entries)
          .set({ signalCount: sql`greatest(${entries.signalCount} - 1, 0)` })
          .where(eq(entries.id, entryId));
      }
    }
    const [row] = await tx.select({ n: entries.signalCount }).from(entries).where(eq(entries.id, entryId));
    return row.n;
  });
}

export async function setBookmark(db: Db, userId: string, entryId: string, on: boolean) {
  await visibleEntry(db, entryId);
  if (on) await db.insert(bookmarks).values({ userId, entryId }).onConflictDoNothing();
  else await db.delete(bookmarks).where(and(eq(bookmarks.userId, userId), eq(bookmarks.entryId, entryId)));
}
