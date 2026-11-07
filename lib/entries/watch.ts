import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { entries, projectWatches } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";

/** Watch or unwatch a project. Idempotent. Watching surfaces its updates in notifications. */
export async function setWatch(db: Db, userId: string, projectId: string, on: boolean) {
  const [project] = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.id, projectId), eq(entries.kind, "project"), isNull(entries.deletedAt), isNull(entries.hiddenAt)))
    .limit(1);
  if (!project) throw new UserError("This project is no longer available.", "not_found");
  if (on) {
    await db.insert(projectWatches).values({ userId, entryId: projectId }).onConflictDoNothing();
  } else {
    await db.delete(projectWatches).where(and(eq(projectWatches.userId, userId), eq(projectWatches.entryId, projectId)));
  }
  return on;
}

export async function isWatching(db: Db, userId: string, projectId: string) {
  const [row] = await db
    .select({ n: projectWatches.userId })
    .from(projectWatches)
    .where(and(eq(projectWatches.userId, userId), eq(projectWatches.entryId, projectId)))
    .limit(1);
  return Boolean(row);
}
