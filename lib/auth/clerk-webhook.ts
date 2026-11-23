import "server-only";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { WebhookEvent } from "@clerk/nextjs/webhooks";
import { requestAccountDeletion } from "@/lib/account/deletion";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db";
import { isUniqueViolation } from "@/lib/db/errors";
import { users } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { findReservedInvite } from "@/lib/invites/service";

/**
 * Clerk webhook events (SPEC §3.2). Defense in depth behind Clerk's Restricted sign-up mode:
 *  - user.created: a Clerk account with no invitation behind it is deleted.
 *  - user.updated: the primary verified email is mirrored to users.email.
 *  - user.deleted: the linked member's account deletion starts (30 day grace, then the purge job).
 * Every branch is idempotent because Svix retries on any non-2xx answer.
 */

export type ClerkWebhookDeps = { deleteClerkUser: (clerkUserId: string) => Promise<void> };
export type WebhookOutcome = { handled: boolean; action: string };

type ClerkEmail = { id: string; email_address: string; verification?: { status?: string } | null };
type ClerkUserData = {
  id: string;
  primary_email_address_id: string | null;
  email_addresses: ClerkEmail[];
  public_metadata?: Record<string, unknown> | null;
  /** Milliseconds since the epoch, as Clerk sends it: orders updates to the same user. */
  updated_at?: number;
};

/** The primary email address, only when Clerk has verified it. Lowercased. */
export function primaryVerifiedEmail(data: Pick<ClerkUserData, "primary_email_address_id" | "email_addresses">): string | null {
  const primary = data.email_addresses.find((e) => e.id === data.primary_email_address_id);
  if (!primary || primary.verification?.status !== "verified") return null;
  return primary.email_address.trim().toLowerCase();
}

export async function handleClerkWebhook(db: Db, event: WebhookEvent, deps: ClerkWebhookDeps): Promise<WebhookOutcome> {
  switch (event.type) {
    case "user.created":
      return onUserCreated(db, event.data as unknown as ClerkUserData, deps);
    case "user.updated":
      return onUserUpdated(db, event.data as unknown as ClerkUserData);
    case "user.deleted":
      return onUserDeleted(db, (event.data as { id?: string }).id);
    default:
      return { handled: false, action: "ignored_event" };
  }
}

async function onUserCreated(db: Db, data: ClerkUserData, deps: ClerkWebhookDeps): Promise<WebhookOutcome> {
  const [linked] = await db.select({ id: users.id }).from(users).where(eq(users.identityId, data.id)).limit(1);
  if (linked) return { handled: true, action: "already_linked" };

  const email = primaryVerifiedEmail(data);
  if (email) {
    // An administrator row pre-provisioned by `pnpm founders:create` (no identity yet) is linked on first sign-in by email.
    const [preProvisioned] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), isNull(users.identityId), ne(users.status, "deleted")))
      .limit(1);
    if (preProvisioned) return { handled: true, action: "preprovisioned" };

    // An invitation reserved for this verified address (the sign-up ticket carries its code in public metadata).
    const code = typeof data.public_metadata?.inviteCode === "string" ? data.public_metadata.inviteCode : null;
    const invite = (code ? await findReservedInvite(db, { email, code }) : null) ?? (await findReservedInvite(db, { email }));
    if (invite) return { handled: true, action: "invited" };
  }

  await deps.deleteClerkUser(data.id);
  await audit(db, null, "clerk.user_rejected", { type: "clerk_user", id: data.id }, { reason: email ? "no_invitation" : "no_verified_email" });
  return { handled: true, action: "deleted_unmatched" };
}

/**
 * Applies a Clerk email change. The member row is locked and read again inside the transaction, so a change that arrives
 * while the account is being erased finds a tombstone (or a different identity) and writes nothing, and only an update
 * newer than the last one applied counts: Clerk's `updated_at` is kept, so two changes delivered out of order leave the
 * newer address, not the older one.
 */
async function onUserUpdated(db: Db, data: ClerkUserData): Promise<WebhookOutcome> {
  const email = primaryVerifiedEmail(data);
  const revision = typeof data.updated_at === "number" ? data.updated_at : null;
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ id: users.id }).from(users).where(eq(users.identityId, data.id)).limit(1);
    if (!found) return { handled: false, action: "ignored_unlinked" };
    const [row] = await tx.select().from(users).where(eq(users.id, found.id)).for("update");
    if (!row || row.status === "deleted" || row.identityId !== data.id) return { handled: false, action: "ignored_unlinked" };
    if (!email) return { handled: false, action: "ignored_no_verified_email" };
    if (revision !== null && row.clerkRevision !== null && revision <= row.clerkRevision) return { handled: true, action: "ignored_stale" };
    const seen = revision === null ? {} : { clerkRevision: revision };
    if (email === row.email) {
      if (revision !== null) await tx.update(users).set(seen).where(eq(users.id, row.id));
      return { handled: true, action: "unchanged" };
    }

    const [clash] = await tx.select({ id: users.id }).from(users).where(and(eq(users.email, email), ne(users.id, row.id))).limit(1);
    if (clash) {
      // Emails are unique. Do not apply it and do not name the other account.
      await audit(tx, row.id, "user.email_sync_conflict", { type: "user", id: row.id }, {});
      return { handled: true, action: "email_conflict" };
    }
    try {
      await tx.transaction(async (inner) => {
        await inner.update(users).set({ email, ...seen }).where(eq(users.id, row.id));
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        await audit(tx, row.id, "user.email_sync_conflict", { type: "user", id: row.id }, {});
        return { handled: true, action: "email_conflict" };
      }
      throw err;
    }
    await audit(tx, row.id, "user.email_sync", { type: "user", id: row.id }, { from: row.email, to: email });
    return { handled: true, action: "email_synced" };
  });
}

async function onUserDeleted(db: Db, clerkUserId: string | undefined): Promise<WebhookOutcome> {
  if (!clerkUserId) return { handled: false, action: "ignored_no_id" };
  const [row] = await db.select().from(users).where(eq(users.identityId, clerkUserId)).limit(1);
  if (!row || row.status === "deleted") return { handled: false, action: "ignored_unlinked" };
  try {
    await requestAccountDeletion(db, row.id, { source: "clerk" });
  } catch (err) {
    if (err instanceof UserError && err.code === "founder") {
      // Administrators change only through the CLI (SPEC §3); someone deleting the Clerk user must not start a purge.
      await audit(db, row.id, "account.deletion_blocked", { type: "user", id: row.id }, { source: "clerk", reason: "founder" });
      return { handled: true, action: "founder_blocked" };
    }
    // An administrator deleting the account removes the Clerk user, and this event can arrive before that commit is visible.
    if (err instanceof UserError && err.code === "not_found") return { handled: false, action: "ignored_unlinked" };
    throw err;
  }
  return { handled: true, action: "deletion_requested" };
}
