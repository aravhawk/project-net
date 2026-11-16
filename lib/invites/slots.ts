import "server-only";
import { and, eq, gt, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { invites, users } from "@/lib/db/schema";
import { INVITE_SLOTS } from "@/lib/env";

/**
 * `unlimited` is true for founders: they have no invitation cap (and no daily limit), and `cap` and `available` are
 * then `Infinity`. Every consumer that draws slots or prints a count must check `unlimited` first.
 */
export type SlotSummary = { unlimited: boolean; cap: number; redeemed: number; pending: number; available: number };

/** Founders invite without any limit: no slot cap and no daily limit (service layer and the database trigger agree). */
export const hasUnlimitedInvites = (role: string | null | undefined) => role === "founder";

/**
 * Slot accounting (SPEC §3): cap = 10 + extra_slots. Redeemed invites consume a slot forever;
 * open unexpired invites hold one; expired/revoked return it. Founders are uncapped.
 */
export async function getSlotSummary(db: DbOrTx, userId: string): Promise<SlotSummary> {
  // Independent of each other, so one database round trip instead of two (this runs for every page in the shell).
  const [[u], [c]] = await Promise.all([
    db.select({ extra: users.extraSlots, role: users.role }).from(users).where(eq(users.id, userId)),
    db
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
      ),
  ]);
  if (hasUnlimitedInvites(u?.role)) {
    return { unlimited: true, cap: Infinity, redeemed: c.redeemed, pending: c.pending, available: Infinity };
  }
  const cap = Math.max(0, INVITE_SLOTS + (u?.extra ?? 0));
  return { unlimited: false, cap, redeemed: c.redeemed, pending: c.pending, available: Math.max(0, cap - c.redeemed - c.pending) };
}
