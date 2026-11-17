import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { auditLog, follows, invites, nameReviews, notificationPrefs, users } from "@/lib/db/schema";
import { issueInvite, reserveInvite } from "@/lib/invites/service";
import { registerMember } from "./register";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

async function reserved(email = "grace@example.com", inviterOverrides: Partial<typeof users.$inferInsert> = {}) {
  const inviter = await makeUser(db, inviterOverrides);
  const invite = await issueInvite(db, inviter.id, {});
  await reserveInvite(db, invite.code, email);
  return { inviter, invite, email };
}

const base = { legalName: "Grace Hopper", handle: "grace_h", acceptCoc: true, acceptTerms: true, confirmAge: true };

describe("registerMember", () => {
  it("creates an active member, redeems the invite, follows and notifies the inviter and records lineage", async () => {
    const { inviter, invite, email } = await reserved();
    const user = await registerMember(db, { ...base, identityId: "dev:grace@example.com", email, inviteId: invite.id, bio: " Compilers. " });

    expect(user).toMatchObject({
      status: "active",
      legalName: "Grace Hopper",
      handle: "grace_h",
      invitedById: inviter.id,
      inviteId: invite.id,
      bio: "Compilers.",
      email,
    });
    expect(user.cocAcceptedAt).not.toBeNull();
    expect(user.termsAcceptedAt).not.toBeNull();
    expect(user.ageConfirmedAt).not.toBeNull();
    // Verification is optional now: the member is active (and the inviter told) from registration.
    expect(user.activatedAt).not.toBeNull();
    expect(user.onboardedAt).toBeNull();
    const [prefs] = await db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, user.id));
    expect(prefs.emailDigest).toBe("off");

    const [row] = await db.select().from(invites).where(eq(invites.id, invite.id));
    expect(row).toMatchObject({ status: "redeemed", redeemedById: user.id });
    const [follow] = await db.select().from(follows).where(eq(follows.followerId, user.id));
    expect(follow.followeeId).toBe(inviter.id);
    const log = await db.select().from(auditLog).where(eq(auditLog.action, "user.register"));
    expect(log).toHaveLength(1);
  });

  it("enables daily digest when a new member opts in", async () => {
    const { invite, email } = await reserved();
    const user = await registerMember(db, { ...base, identityId: "dev:opt-in", email, inviteId: invite.id, digestOptIn: true });
    const [prefs] = await db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, user.id));
    expect(prefs.emailDigest).toBe("daily");
  });

  it("requires the code of conduct", async () => {
    const { invite, email } = await reserved();
    await expect(registerMember(db, { ...base, acceptCoc: false, identityId: "dev:x", email, inviteId: invite.id })).rejects.toMatchObject({
      code: "coc_required",
    });
  });

  it("requires the terms and privacy policy", async () => {
    const { invite, email } = await reserved();
    await expect(registerMember(db, { ...base, acceptTerms: false, identityId: "dev:x", email, inviteId: invite.id })).rejects.toMatchObject({
      code: "terms_required",
    });
  });

  it("requires confirming the minimum age, and creates nobody when it is missing", async () => {
    const { invite, email } = await reserved();
    await expect(registerMember(db, { ...base, confirmAge: false, identityId: "dev:x", email, inviteId: invite.id })).rejects.toMatchObject({
      code: "age_required",
    });
    expect(await db.select().from(users).where(eq(users.email, email))).toHaveLength(0);
    const [row] = await db.select().from(invites).where(eq(invites.id, invite.id));
    expect(row.status).toBe("open");
  });

  it("only redeems for the email the invitation was reserved for", async () => {
    const { invite } = await reserved("grace@example.com");
    await expect(
      registerMember(db, { ...base, identityId: "dev:other@example.com", email: "other@example.com", inviteId: invite.id }),
    ).rejects.toMatchObject({ code: "invite_invalid" });
    expect(await db.select().from(users).where(eq(users.handle, "grace_h"))).toHaveLength(0);
    const [row] = await db.select().from(invites).where(eq(invites.id, invite.id));
    expect(row.status).toBe("open");
  });

  it("a code works once, even when two registrations race", async () => {
    const { invite, email } = await reserved();
    const attempt = (handle: string, identityId: string) =>
      registerMember(db, { ...base, handle, identityId, email, inviteId: invite.id }).then(
        () => "ok",
        (e: { code?: string }) => e.code ?? "error",
      );
    const results = await Promise.all([attempt("grace_one", "dev:a"), attempt("grace_two", "dev:b")]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(await db.select().from(users).where(eq(users.email, email))).toHaveLength(1);
  });

  it("rejects an invite that was revoked or expired in the meantime", async () => {
    const { invite, email } = await reserved();
    await db.update(invites).set({ status: "revoked" }).where(eq(invites.id, invite.id));
    await expect(registerMember(db, { ...base, identityId: "dev:g", email, inviteId: invite.id })).rejects.toMatchObject({ code: "invite_invalid" });

    const second = await reserved("ada@example.com");
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, second.invite.id));
    await expect(
      registerMember(db, { ...base, handle: "ada_l", identityId: "dev:a", email: second.email, inviteId: second.invite.id }),
    ).rejects.toMatchObject({ code: "invite_invalid" });
  });

  it("rejects an unavailable or look-alike handle", async () => {
    await makeUser(db, { handle: "rnaster" });
    const { invite, email } = await reserved();
    for (const handle of ["rnaster", "master", "admin", "ab"]) {
      await expect(registerMember(db, { ...base, handle, identityId: "dev:g", email, inviteId: invite.id })).rejects.toMatchObject({
        code: "handle_unavailable",
      });
    }
  });

  it("does not queue a review for an unusual but legitimate real name", async () => {
    const plain = await reserved("richard@example.com");
    const user = await registerMember(db, {
      ...base,
      legalName: "Richard Cockburn",
      handle: "rcockburn",
      identityId: "dev:r",
      email: plain.email,
      inviteId: plain.invite.id,
    });
    expect(user.nameStatus).toBe("unchecked");
    expect(await db.select().from(nameReviews).where(eq(nameReviews.userId, user.id))).toHaveLength(0);
  });

  it("refuses an email that already has an account", async () => {
    const { invite } = await reserved("taken@example.com");
    await makeUser(db, { email: "taken@example.com" });
    await expect(
      registerMember(db, { ...base, identityId: "dev:t", email: "taken@example.com", inviteId: invite.id }),
    ).rejects.toMatchObject({ code: "already_registered" });
  });

  it("validates the legal name", async () => {
    const { invite, email } = await reserved();
    for (const legalName of ["", "G", "https://spam.example", "12345", "Name@example.com"]) {
      await expect(registerMember(db, { ...base, legalName, identityId: "dev:g", email, inviteId: invite.id })).rejects.toMatchObject({ code: "invalid_name" });
    }
  });
});
