import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebhookEvent } from "@clerk/nextjs/webhooks";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { auditLog, invites, users } from "@/lib/db/schema";
import { handleClerkWebhook, primaryVerifiedEmail } from "./clerk-webhook";

const days = (n: number) => new Date(Date.now() + n * 86_400_000);

function clerkUser(id: string, email: string | null, extra: { verified?: boolean; metadata?: Record<string, unknown>; updatedAt?: number } = {}) {
  return {
    id,
    ...(extra.updatedAt === undefined ? {} : { updated_at: extra.updatedAt }),
    primary_email_address_id: email ? "idn_1" : null,
    email_addresses: email ? [{ id: "idn_1", email_address: email, verification: { status: extra.verified === false ? "unverified" : "verified" } }] : [],
    public_metadata: extra.metadata ?? {},
  };
}
const event = (type: "user.created" | "user.updated", data: ReturnType<typeof clerkUser>) => ({ type, data, object: "event" }) as unknown as WebhookEvent;
const deleted = (id: string) => ({ type: "user.deleted", data: { id, deleted: true, object: "user" }, object: "event" }) as unknown as WebhookEvent;

describe("clerk webhook handling", () => {
  let db: Db;
  let deleteClerkUser: ReturnType<typeof vi.fn<(id: string) => Promise<void>>>;
  const deps = () => ({ deleteClerkUser });

  beforeEach(async () => {
    db = await createTestDb();
    deleteClerkUser = vi.fn(async () => {});
  });

  async function reserve(email: string, over: Partial<typeof invites.$inferInsert> = {}) {
    const issuer = await makeUser(db);
    const [invite] = await db
      .insert(invites)
      .values({ code: "PN-TEST-0001", issuerId: issuer.id, status: "open", reservedEmail: email, reservedAt: new Date(), expiresAt: days(5), ...over })
      .returning();
    return { issuer, invite };
  }

  describe("user.created", () => {
    it("deletes a Clerk user nobody invited", async () => {
      const out = await handleClerkWebhook(db, event("user.created", clerkUser("user_x", "stranger@example.org")), deps());
      expect(out.action).toBe("deleted_unmatched");
      expect(deleteClerkUser).toHaveBeenCalledWith("user_x");
      const log = await db.select().from(auditLog).where(eq(auditLog.action, "clerk.user_rejected"));
      expect(log).toHaveLength(1);
      expect(log[0].meta).toEqual({ reason: "no_invitation" });
    });

    it("deletes a Clerk user without a verified email", async () => {
      await reserve("pending@example.org");
      const out = await handleClerkWebhook(db, event("user.created", clerkUser("user_x", "pending@example.org", { verified: false })), deps());
      expect(out.action).toBe("deleted_unmatched");
      expect(deleteClerkUser).toHaveBeenCalledTimes(1);
      expect(await handleClerkWebhook(db, event("user.created", clerkUser("user_y", null)), deps())).toMatchObject({ action: "deleted_unmatched" });
    });

    it("keeps a user who holds a reserved invitation, by metadata code or by email", async () => {
      await reserve("ada@example.org");
      const byCode = await handleClerkWebhook(db, event("user.created", clerkUser("user_a", "Ada@Example.org", { metadata: { inviteCode: "pn-test-0001" } })), deps());
      expect(byCode.action).toBe("invited");
      const byEmail = await handleClerkWebhook(db, event("user.created", clerkUser("user_b", "ada@example.org")), deps());
      expect(byEmail.action).toBe("invited");
      expect(deleteClerkUser).not.toHaveBeenCalled();
    });

    it("does not let someone else's reservation cover a different email", async () => {
      await reserve("ada@example.org");
      const out = await handleClerkWebhook(db, event("user.created", clerkUser("user_z", "mallory@example.org", { metadata: { inviteCode: "PN-TEST-0001" } })), deps());
      expect(out.action).toBe("deleted_unmatched");
    });

    it("deletes when the invitation was revoked or expired in the meantime", async () => {
      await reserve("late@example.org", { status: "revoked" });
      expect((await handleClerkWebhook(db, event("user.created", clerkUser("user_r", "late@example.org")), deps())).action).toBe("deleted_unmatched");
      await db.delete(invites);
      await reserve("old@example.org", { expiresAt: days(-1) });
      expect((await handleClerkWebhook(db, event("user.created", clerkUser("user_e", "old@example.org")), deps())).action).toBe("deleted_unmatched");
    });

    it("keeps a pre-provisioned administrator and an already linked member", async () => {
      await makeUser(db, { email: "founder@example.org", identityId: null, role: "founder", handle: "fnd" });
      const linked = await makeUser(db, { identityId: "user_linked" });
      expect((await handleClerkWebhook(db, event("user.created", clerkUser("user_f", "founder@example.org")), deps())).action).toBe("preprovisioned");
      expect((await handleClerkWebhook(db, event("user.created", clerkUser("user_linked", linked.email)), deps())).action).toBe("already_linked");
      expect(deleteClerkUser).not.toHaveBeenCalled();
    });

    it("a row already linked to another Clerk user does not count as pre-provisioned", async () => {
      const existing = await makeUser(db, { identityId: "user_first" });
      const out = await handleClerkWebhook(db, event("user.created", clerkUser("user_second", existing.email)), deps());
      expect(out.action).toBe("deleted_unmatched");
    });

    it("propagates a Clerk failure so Svix retries", async () => {
      deleteClerkUser.mockRejectedValueOnce(new Error("clerk down"));
      await expect(handleClerkWebhook(db, event("user.created", clerkUser("user_x", "nobody@example.org")), deps())).rejects.toThrow("clerk down");
    });
  });

  describe("user.updated", () => {
    it("mirrors a verified primary email and audits it", async () => {
      const m = await makeUser(db, { identityId: "user_m", email: "old@example.org" });
      const out = await handleClerkWebhook(db, event("user.updated", clerkUser("user_m", "New@Example.org")), deps());
      expect(out.action).toBe("email_synced");
      expect((await db.select().from(users).where(eq(users.id, m.id)))[0].email).toBe("new@example.org");
      const log = await db.select().from(auditLog).where(eq(auditLog.action, "user.email_sync"));
      expect(log[0].meta).toEqual({ from: "old@example.org", to: "new@example.org" });
      expect((await handleClerkWebhook(db, event("user.updated", clerkUser("user_m", "new@example.org")), deps())).action).toBe("unchanged");
    });

    it("applies only the newest of two updates delivered out of order, and nothing to an erased member (#30)", async () => {
      const m = await makeUser(db, { identityId: "user_m", email: "old@example.org" });
      const apply = async (email: string, updatedAt: number) => (await handleClerkWebhook(db, event("user.updated", clerkUser("user_m", email, { updatedAt })), deps())).action;
      expect(await apply("second@example.org", 2000)).toBe("email_synced");
      expect(await apply("first@example.org", 1000)).toBe("ignored_stale");
      expect(await apply("second@example.org", 2000)).toBe("ignored_stale");
      expect((await db.select().from(users).where(eq(users.id, m.id)))[0].email).toBe("second@example.org");
      expect(await apply("third@example.org", 3000)).toBe("email_synced");

      await db.update(users).set({ status: "deleted", email: "tombstone@example.invalid" }).where(eq(users.id, m.id));
      expect(await apply("back@example.org", 4000)).toBe("ignored_unlinked");
      expect((await db.select().from(users).where(eq(users.id, m.id)))[0].email).toBe("tombstone@example.invalid");
    });

    it("never applies an email that belongs to another member", async () => {
      const m = await makeUser(db, { identityId: "user_m", email: "mine@example.org" });
      await makeUser(db, { email: "taken@example.org" });
      const out = await handleClerkWebhook(db, event("user.updated", clerkUser("user_m", "taken@example.org")), deps());
      expect(out.action).toBe("email_conflict");
      expect((await db.select().from(users).where(eq(users.id, m.id)))[0].email).toBe("mine@example.org");
      const log = await db.select().from(auditLog).where(eq(auditLog.action, "user.email_sync_conflict"));
      expect(log).toHaveLength(1);
      expect(JSON.stringify(log[0].meta)).not.toContain("taken@example.org");
    });

    it("ignores unverified emails, unknown users and tombstones", async () => {
      await makeUser(db, { identityId: "user_m", email: "mine@example.org" });
      expect((await handleClerkWebhook(db, event("user.updated", clerkUser("user_m", "x@example.org", { verified: false })), deps())).action).toBe("ignored_no_verified_email");
      expect((await handleClerkWebhook(db, event("user.updated", clerkUser("user_nobody", "x@example.org")), deps())).action).toBe("ignored_unlinked");
    });
  });

  describe("user.deleted", () => {
    it("starts account deletion for the linked member, once", async () => {
      const m = await makeUser(db, { identityId: "user_m" });
      expect((await handleClerkWebhook(db, deleted("user_m"), deps())).action).toBe("deletion_requested");
      const [row] = await db.select().from(users).where(eq(users.id, m.id));
      expect(row.deletionRequestedAt).not.toBeNull();
      const first = row.deletionRequestedAt!.getTime();
      await handleClerkWebhook(db, deleted("user_m"), deps());
      expect((await db.select().from(users).where(eq(users.id, m.id)))[0].deletionRequestedAt!.getTime()).toBe(first);
      expect((await db.select().from(auditLog).where(eq(auditLog.action, "account.deletion_requested")))[0].meta).toEqual({ source: "clerk" });
    });

    it("never starts a purge for an administrator", async () => {
      const f = await makeUser(db, { identityId: "user_f", role: "founder" });
      expect((await handleClerkWebhook(db, deleted("user_f"), deps())).action).toBe("founder_blocked");
      expect((await db.select().from(users).where(eq(users.id, f.id)))[0].deletionRequestedAt).toBeNull();
    });

    it("ignores users we do not know", async () => {
      expect((await handleClerkWebhook(db, deleted("user_unknown"), deps())).handled).toBe(false);
    });
  });

  it("ignores other event types", async () => {
    const out = await handleClerkWebhook(db, { type: "session.created", data: {}, object: "event" } as unknown as WebhookEvent, deps());
    expect(out).toEqual({ handled: false, action: "ignored_event" });
  });

  it("reads only a verified primary email", () => {
    expect(primaryVerifiedEmail(clerkUser("u", "A@B.co"))).toBe("a@b.co");
    expect(primaryVerifiedEmail(clerkUser("u", "a@b.co", { verified: false }))).toBeNull();
    expect(primaryVerifiedEmail({ primary_email_address_id: "idn_other", email_addresses: clerkUser("u", "a@b.co").email_addresses })).toBeNull();
  });
});
