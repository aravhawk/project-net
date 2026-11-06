import "server-only";
import { auditLog } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/db";

export async function audit(
  db: DbOrTx,
  actorId: string | null,
  action: string,
  target?: { type: string; id: string },
  meta: Record<string, unknown> = {},
) {
  await db.insert(auditLog).values({ actorId, action, targetType: target?.type, targetId: target?.id, meta });
}
