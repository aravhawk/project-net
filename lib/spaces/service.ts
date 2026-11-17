import "server-only";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { spaceMembers, spaces } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";

/** Join a space. Idempotent. Joining feeds the Following tab. */
export async function joinSpace(db: DbOrTx, userId: string, spaceId: string) {
  const [space] = await db.select({ archivedAt: spaces.archivedAt }).from(spaces).where(eq(spaces.id, spaceId)).limit(1);
  if (!space) throw new UserError("This space doesn’t exist.", "not_found");
  if (space.archivedAt) throw new UserError("This space is archived.", "invalid");
  await db.insert(spaceMembers).values({ spaceId, userId }).onConflictDoNothing();
}

/** Leave a space. Stewards stay until an administrator changes their role. */
export async function leaveSpace(db: DbOrTx, userId: string, spaceId: string) {
  const [row] = await db
    .select({ role: spaceMembers.role })
    .from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)))
    .limit(1);
  if (!row) return;
  if (row.role === "steward") throw new UserError("Stewards stay in the spaces they steward. Ask an administrator to change your role first.", "invalid");
  await db.delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
}
