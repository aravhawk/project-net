import "server-only";
import { and, eq, gt, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { invites, users } from "@/lib/db/schema";
import { INVITE_SLOTS } from "@/lib/env";

export type SlotSummary = { cap: number; redeemed: number; pending: number; available: number };

/**
 * Slot accounting (SPEC §3): cap = 10 + extra_slots. Redeemed invites consume a slot forever;
 * open unexpired invites hold one; expired/revoked return it.
 */
export async function getSlotSummary(db: DbOrTx, userId: string): Promise<SlotSummary> {
  const [u] = await db.select({ extra: users.extraSlots }).from(users).where(eq(users.id, userId));
  const [c] = await db
    .select({
      redeemed: sql<number>`count(*) filter (where ${invites.status} = 'redeemed')`.mapWith(Number),
      pending: sql<number>`count(*) filter (where ${invites.status} = 'open')`.mapWith(Number),
    })
    .from(invites)
    .where(
      and(
        eq(invites.issuerId, userId),
        or(eq(invites.status, "redeemed"), and(eq(invites.status, "open"), gt(invites.expiresAt, sql`now()`))),
      ),
    );
  const cap = Math.max(0, INVITE_SLOTS + (u?.extra ?? 0));
  return { cap, redeemed: c.redeemed, pending: c.pending, available: Math.max(0, cap - c.redeemed - c.pending) };
}
