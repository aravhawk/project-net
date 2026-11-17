import "server-only";
import { cache } from "react";
import { and, eq, gt, or, sql } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db";
import { invites, users, type User } from "@/lib/db/schema";
import { INVITE_SLOTS } from "@/lib/env";
import { hasUnlimitedInvites } from "@/lib/roles";

/**
 * `unlimited` is true for administrators and outreach members: they have no invitation cap, and `cap` and `available` are
 * then `Infinity`. Every consumer that draws slots or prints a count must check `unlimited` first.
 */
export type SlotSummary = { unlimited: boolean; cap: number; redeemed: number; pending: number; available: number };

export { hasUnlimitedInvites } from "@/lib/roles";

/**
 * Slot accounting (SPEC §3): cap = 10 + extra_slots. Redeemed invites consume a slot forever;
 * open unexpired invites hold one; expired/revoked return it. Administrators and outreach members are uncapped. Invitations
 * sent before a member left outreach are not counted at all (`users.inviteResetAt`).
 */
export async function getSlotSummary(db: DbOrTx, userId: string): Promise<SlotSummary> {
  // Independent of each other, so one database round trip instead of two.
  const [[u], c] = await Promise.all([
    db.select({ extraSlots: users.extraSlots, role: users.role }).from(users).where(eq(users.id, userId)),
    countInvites(db, userId),
  ]);
  return summarize(u, c);
}

/**
 * The signed-in member's slots for render paths (the shell, the home rail, /invites), from the viewer row that
 * getViewer already loaded, so only the invitation count is queried, and that once per request. Actions keep using
 * getSlotSummary, which reads the row fresh (inside a transaction when it needs to).
 */
export function getViewerSlotSummary(viewer: Pick<User, "id" | "role" | "extraSlots">): Promise<SlotSummary> {
  return viewerSlots(viewer.id, viewer.role, viewer.extraSlots);
}

// Keyed on primitives so every caller in a request shares one result, whichever object it passes.
const viewerSlots = cache(async (id: string, role: User["role"], extraSlots: number) =>
  slotSummaryFor(await getDb(), { id, role, extraSlots }),
);

/** getSlotSummary for a member whose row is already loaded: only the invitations are counted. */
export async function slotSummaryFor(db: DbOrTx, user: Pick<User, "id" | "role" | "extraSlots">): Promise<SlotSummary> {
  return summarize(user, await countInvites(db, user.id));
}

async function countInvites(db: DbOrTx, userId: string) {
  const [c] = await db
    .select({
      redeemed: sql<number>`count(*) filter (where ${invites.status} = 'redeemed')`.mapWith(Number),
      pending: sql<number>`count(*) filter (where ${invites.status} = 'open')`.mapWith(Number),
    })
    .from(invites)
    .where(
      and(
        eq(invites.issuerId, userId),
        // Only invitations created since the member last left outreach count (see users.inviteResetAt). Earlier ones
        // stay valid and can still be accepted; they just no longer take a slot.
        sql`${invites.createdAt} >= coalesce((select u.invite_reset_at from users u where u.id = ${userId}), '-infinity'::timestamptz)`,
        or(eq(invites.status, "redeemed"), and(eq(invites.status, "open"), gt(invites.expiresAt, sql`now()`))),
      ),
    );
  return c;
}

function summarize(u: { role: string; extraSlots: number } | undefined, c: { redeemed: number; pending: number }): SlotSummary {
  if (hasUnlimitedInvites(u?.role)) {
    return { unlimited: true, cap: Infinity, redeemed: c.redeemed, pending: c.pending, available: Infinity };
  }
  const cap = Math.max(0, INVITE_SLOTS + (u?.extraSlots ?? 0));
  return { unlimited: false, cap, redeemed: c.redeemed, pending: c.pending, available: Math.max(0, cap - c.redeemed - c.pending) };
}
