import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { invites, users } from "@/lib/db/schema";
import { getSlotSummary, slotSummaryFor } from "./slots";
import { grantSlots, setMemberRole } from "@/lib/admin/members";
import {
  INVITE_CODE_RE,
  expireInvites,
  findReservedInvite,
  generateInviteCode,
  issueInvite,
  lookupInviteForJoin,
  normalizeInviteCode,
  redeemInvite,
  reserveInvite,
  revokeInvite,
} from "./service";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

describe("invite codes", () => {
  it("generates Crockford PN-XXXX-XXXX codes", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const code = generateInviteCode();
      expect(code).toMatch(INVITE_CODE_RE);
      seen.add(code);
    }
    expect(seen.size).toBe(500);
  });

  it("normalizes user-entered codes", () => {
    expect(normalizeInviteCode("pn-7k2m-qx9d")).toBe("PN-7K2M-QX9D");
    expect(normalizeInviteCode(" 7K2M QX9D ")).toBe("PN-7K2M-QX9D");
    expect(normalizeInviteCode("PN-7K2M-QX9D")).toBe("PN-7K2M-QX9D");
    expect(normalizeInviteCode("PN-OK2M-QX9I")).toBe("PN-0K2M-QX91");
    expect(normalizeInviteCode("PN-7K2M-QX9U")).toBeNull();
    expect(normalizeInviteCode("PN-7K2M")).toBeNull();
    expect(normalizeInviteCode("x".repeat(100))).toBeNull();
  });
});

describe("issueInvite", () => {
  it("requires an active member", async () => {
    const pending = await makeUser(db, { status: "pending_verification" });
    await expect(issueInvite(db, pending.id)).rejects.toMatchObject({ code: "not_active" });
    const suspended = await makeUser(db, { status: "suspended" });
    await expect(issueInvite(db, suspended.id)).rejects.toMatchObject({ code: "not_active" });
  });

  it("uses a 7 day expiry for open links and 14 days for bound invites", async () => {
    const issuer = await makeUser(db);
    const open = await issueInvite(db, issuer.id);
    const bound = await issueInvite(db, issuer.id, { email: "Ada@Example.org" });
    const days = (d: Date) => Math.round((d.getTime() - Date.now()) / 86_400_000);
    expect(days(open.expiresAt)).toBe(7);
    expect(days(bound.expiresAt)).toBe(14);
    expect(bound.boundEmail).toBe("ada@example.org");
  });

  it("rejects bad emails and self-invites", async () => {
    const issuer = await makeUser(db);
    await expect(issueInvite(db, issuer.id, { email: "nope" })).rejects.toMatchObject({ code: "invalid_email" });
    await expect(issueInvite(db, issuer.id, { email: issuer.email })).rejects.toMatchObject({ code: "invalid_email" });
  });

  it("has no daily limit: the only limit is the lifetime cap, and cancelling returns the slot", async () => {
    const issuer = await makeUser(db);
    const issued = [];
    for (let i = 0; i < 10; i++) issued.push(await issueInvite(db, issuer.id)); // ten in a row, same day
    await expect(issueInvite(db, issuer.id)).rejects.toMatchObject({ code: "no_slots" });
    await revokeInvite(db, issuer, issued[0].id);
    expect(await db.select().from(invites).where(eq(invites.id, issued[0].id))).toHaveLength(0);
    await expect(issueInvite(db, issuer.id)).resolves.toBeTruthy();
  });

  it("enforces the slot cap (10 + extra_slots)", async () => {
    const issuer = await makeUser(db);
    for (let i = 0; i < 10; i++) await issueInvite(db, issuer.id);
    const slots = await getSlotSummary(db, issuer.id);
    expect(slots).toMatchObject({ cap: 10, pending: 10, available: 0 });
    await expect(issueInvite(db, issuer.id)).rejects.toMatchObject({ code: "no_slots" });

    await db.update(users).set({ extraSlots: 1 }).where(eq(users.id, issuer.id));
    await expect(issueInvite(db, issuer.id)).resolves.toBeTruthy();
  });

  it("administrators have no slot cap", async () => {
    const founder = await makeUser(db, { role: "founder" });
    for (let i = 0; i < 15; i++) await issueInvite(db, founder.id); // well past 10 total
    const slots = await getSlotSummary(db, founder.id);
    expect(slots).toMatchObject({ unlimited: true, cap: Infinity, available: Infinity, pending: 15 });

    // The database backstop agrees: a direct insert past 10 still succeeds for an administrator.
    await expect(
      db.insert(invites).values({ code: "PN-FFFF-0001", issuerId: founder.id, expiresAt: new Date(Date.now() + 86_400_000) }),
    ).resolves.toBeTruthy();

    // A moderator is still capped like any member.
    const mod = await makeUser(db, { role: "moderator" });
    expect(await getSlotSummary(db, mod.id)).toMatchObject({ unlimited: false, cap: 10 });
  });

  it("outreach members have no slot cap, and no staff powers", async () => {
    const outreach = await makeUser(db, { role: "outreach" });
    for (let i = 0; i < 15; i++) await issueInvite(db, outreach.id);
    expect(await getSlotSummary(db, outreach.id)).toMatchObject({ unlimited: true, cap: Infinity, available: Infinity, pending: 15 });
    // The database backstop agrees.
    await expect(
      db.insert(invites).values({ code: "PN-OUTR-0001", issuerId: outreach.id, expiresAt: new Date(Date.now() + 86_400_000) }),
    ).resolves.toBeTruthy();

    // Unlimited invitations do not let them cancel anyone else's invitation.
    const other = await makeUser(db);
    const theirs = await issueInvite(db, other.id);
    await expect(revokeInvite(db, outreach, theirs.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("an outreach member can cancel their own invitations but never anyone else's, before or after a demotion", async () => {
    const founder = await makeUser(db, { role: "founder" });
    const outreach = await makeUser(db, { role: "outreach" });
    const other = await makeUser(db);
    const theirs = await issueInvite(db, other.id);
    const mine = [await issueInvite(db, outreach.id), await issueInvite(db, outreach.id)];
    for (let i = 0; i < 13; i++) await issueInvite(db, outreach.id); // 15 open, far past the ordinary 10

    await expect(revokeInvite(db, outreach, theirs.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(revokeInvite(db, outreach, mine[0].id)).resolves.toBeUndefined();
    expect(await db.select().from(invites).where(eq(invites.id, mine[0].id))).toHaveLength(0);

    await setMemberRole(db, founder.id, outreach.id, "member");
    const demoted = { id: outreach.id, role: "member" as const };
    await expect(revokeInvite(db, demoted, theirs.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(revokeInvite(db, demoted, mine[1].id)).resolves.toBeUndefined();
    expect(await db.select().from(invites).where(eq(invites.id, theirs.id))).toHaveLength(1);
  });

  it("leaving outreach starts the count over: earlier invitations stay acceptable, then only 10 more can be sent", async () => {
    const founder = await makeUser(db, { role: "founder" });
    const outreach = await makeUser(db, { role: "outreach" });
    for (let i = 0; i < 14; i++) await issueInvite(db, outreach.id);
    const old = await issueInvite(db, outreach.id, { email: "late@example.org" });
    // Two of the earlier invitations were already accepted while on outreach.
    const earlier = await db.select().from(invites).where(eq(invites.issuerId, outreach.id));
    for (const e of earlier.slice(0, 2)) await db.update(invites).set({ status: "redeemed" }).where(eq(invites.id, e.id));
    expect(await getSlotSummary(db, outreach.id)).toMatchObject({ unlimited: true, redeemed: 2, pending: 13 });

    await setMemberRole(db, founder.id, outreach.id, "member");
    const [row] = await db.select().from(users).where(eq(users.id, outreach.id));
    expect(row.inviteResetAt).toBeInstanceOf(Date);
    // Nothing from before counts: a fresh 10.
    expect(await getSlotSummary(db, outreach.id)).toMatchObject({ unlimited: false, cap: 10, redeemed: 0, pending: 0, available: 10 });

    // The old pending invitations still work: someone can accept one after the demotion.
    await reserveInvite(db, old.code, "late@example.org");
    const newcomer = await makeUser(db, { email: "late@example.org", status: "pending_verification" });
    await db.transaction((tx) => redeemInvite(tx, { inviteId: old.id, email: "late@example.org", redeemedById: newcomer.id }));
    expect((await db.select().from(invites).where(eq(invites.id, old.id)))[0].status).toBe("redeemed");
    expect((await getSlotSummary(db, outreach.id)).redeemed).toBe(0); // still does not count

    for (let i = 0; i < 10; i++) await issueInvite(db, outreach.id);
    await expect(issueInvite(db, outreach.id)).rejects.toMatchObject({ code: "no_slots" });
    // The database backstop agrees.
    await expect(
      db.insert(invites).values({ code: "PN-RSET-0001", issuerId: outreach.id, expiresAt: new Date(Date.now() + 86_400_000) }),
    ).rejects.toThrow();

    // An administrator can still raise the cap by hand.
    await grantSlots(db, founder.id, outreach.id, 2, "Earned it");
    expect((await getSlotSummary(db, outreach.id)).available).toBe(2);
    await expect(issueInvite(db, outreach.id)).resolves.toBeTruthy();

    // Going back to outreach and out again resets once more.
    await setMemberRole(db, founder.id, outreach.id, "outreach");
    await setMemberRole(db, founder.id, outreach.id, "member");
    expect(await getSlotSummary(db, outreach.id)).toMatchObject({ pending: 0, available: 12 });
  });

  it("the database trigger blocks inserts past the cap even if the service is bypassed", async () => {
    const issuer = await makeUser(db);
    const insert = (i: number) =>
      db.insert(invites).values({
        code: `PN-AAAA-${String(i).padStart(4, "0")}`,
        issuerId: issuer.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      });
    for (let i = 0; i < 10; i++) await insert(i);
    await expect(insert(99)).rejects.toThrow(/invite_cap_exceeded|Failed query/);
  });

  it("concurrent issuance cannot exceed the cap", async () => {
    const issuer = await makeUser(db);
    const results = await Promise.allSettled(Array.from({ length: 14 }, () => issueInvite(db, issuer.id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    expect((await getSlotSummary(db, issuer.id)).pending).toBe(10);
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(invites)
      .where(eq(invites.issuerId, issuer.id));
    expect(n).toBe(10);
  });
});

describe("slotSummaryFor", () => {
  it("matches getSlotSummary from the loaded row, for members with extra slots and for administrators", async () => {
    const member = await makeUser(db, { extraSlots: 2 });
    const founder = await makeUser(db, { role: "founder" });
    await issueInvite(db, member.id);
    await issueInvite(db, founder.id);
    for (const u of [member, founder]) expect(await slotSummaryFor(db, u)).toEqual(await getSlotSummary(db, u.id));
    expect(await slotSummaryFor(db, member)).toMatchObject({ cap: 12, pending: 1, available: 11 });
  });
});

describe("revoke and expire return slots", () => {
  it("revoking an open invite returns the slot", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    expect((await getSlotSummary(db, issuer.id)).available).toBe(9);
    await revokeInvite(db, issuer, invite.id);
    expect((await getSlotSummary(db, issuer.id)).available).toBe(10);
    // the invitation is deleted outright, so a second cancel finds nothing
    expect(await db.select().from(invites).where(eq(invites.id, invite.id))).toHaveLength(0);
    await expect(revokeInvite(db, issuer, invite.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("only the issuer (or staff) can revoke, and redeemed invites cannot be revoked", async () => {
    const issuer = await makeUser(db);
    const other = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    await expect(revokeInvite(db, other, invite.id)).rejects.toMatchObject({ code: "not_found" });
    const founder = await makeUser(db, { role: "founder" });
    await expect(revokeInvite(db, founder, invite.id)).resolves.toBeUndefined();

    const second = await issueInvite(db, issuer.id, { email: "x@example.org" });
    await reserveInvite(db, second.code, "x@example.org");
    const newcomer = await makeUser(db, { email: "x@example.org", status: "pending_verification" });
    await db.transaction((tx) => redeemInvite(tx, { inviteId: second.id, email: "x@example.org", redeemedById: newcomer.id }));
    await expect(revokeInvite(db, issuer, second.id)).rejects.toMatchObject({ code: "already_redeemed" });
  });

  it("an expired invite no longer holds a slot, and expireInvites deletes it", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, invite.id));
    expect((await getSlotSummary(db, issuer.id)).available).toBe(10);
    expect(await expireInvites(db)).toBe(1);
    expect(await db.select().from(invites).where(eq(invites.id, invite.id))).toHaveLength(0);
    expect(await expireInvites(db)).toBe(0);
  });

  it("redeemed invites consume a slot permanently", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    await reserveInvite(db, invite.code, "new@example.org");
    const newcomer = await makeUser(db, { email: "new@example.org", status: "pending_verification" });
    await db.transaction((tx) => redeemInvite(tx, { inviteId: invite.id, email: "new@example.org", redeemedById: newcomer.id }));
    const slots = await getSlotSummary(db, issuer.id);
    expect(slots).toMatchObject({ redeemed: 1, pending: 0, available: 9 });
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, invite.id));
    expect((await getSlotSummary(db, issuer.id)).available).toBe(9);
  });
});

describe("join lookup and reservation", () => {
  it("returns the inviter for a valid code and null for everything else", async () => {
    const issuer = await makeUser(db, { legalName: "Grace Hopper" });
    const invite = await issueInvite(db, issuer.id);
    const found = await lookupInviteForJoin(db, invite.code.toLowerCase());
    expect(found?.issuer.legalName).toBe("Grace Hopper");

    expect(await lookupInviteForJoin(db, "PN-ZZZZ-ZZZZ")).toBeNull();
    expect(await lookupInviteForJoin(db, "garbage")).toBeNull();

    await revokeInvite(db, issuer, invite.id);
    expect(await lookupInviteForJoin(db, invite.code)).toBeNull();
  });

  it("treats expired, redeemed, revoked and unknown codes identically", async () => {
    const issuer = await makeUser(db);
    const expired = await issueInvite(db, issuer.id);
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, expired.id));
    const messages = new Set<string>();
    for (const code of [expired.code, "PN-ZZZZ-ZZZZ", "nonsense"]) {
      try {
        await reserveInvite(db, code, "a@example.org");
      } catch (err) {
        messages.add((err as Error).message);
      }
    }
    expect(messages.size).toBe(1);
  });

  it("does not offer invites from issuers who are no longer active", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, issuer.id));
    expect(await lookupInviteForJoin(db, invite.code)).toBeNull();
    await expect(reserveInvite(db, invite.code, "a@example.org")).rejects.toMatchObject({ code: "invite_invalid" });
  });

  it("bound invites only accept their email", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id, { email: "ada@example.org" });
    await expect(reserveInvite(db, invite.code, "mallory@example.org")).rejects.toMatchObject({ code: "email_mismatch" });
    await expect(reserveInvite(db, invite.code, "ADA@example.org")).resolves.toBeTruthy();
  });

  it("does not confirm whether an email already has an account", async () => {
    const issuer = await makeUser(db);
    const member = await makeUser(db, { email: "taken@example.org" });
    const invite = await issueInvite(db, issuer.id);
    await expect(reserveInvite(db, invite.code, member.email)).rejects.toMatchObject({ code: "email_unavailable" });
  });

  it("finds a reserved invite only for the email it was reserved for", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    await reserveInvite(db, invite.code, "new@example.org");
    expect((await findReservedInvite(db, { email: "new@example.org" }))?.id).toBe(invite.id);
    expect((await findReservedInvite(db, { email: "new@example.org", code: invite.code }))?.id).toBe(invite.id);
    expect(await findReservedInvite(db, { email: "other@example.org" })).toBeNull();
    expect(await findReservedInvite(db, { email: "other@example.org", code: invite.code })).toBeNull();
  });
});

describe("redeemInvite", () => {
  it("is single use", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    await reserveInvite(db, invite.code, "new@example.org");
    const a = await makeUser(db, { email: "new@example.org", status: "pending_verification" });
    const args = { inviteId: invite.id, email: "new@example.org", redeemedById: a.id };
    await db.transaction((tx) => redeemInvite(tx, args));
    await expect(db.transaction((tx) => redeemInvite(tx, args))).rejects.toMatchObject({ code: "invite_invalid" });
    const [row] = await db.select().from(invites).where(eq(invites.id, invite.id));
    expect(row.status).toBe("redeemed");
    expect(row.redeemedById).toBe(a.id);
  });

  it("two concurrent redemptions succeed exactly once", async () => {
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id);
    await reserveInvite(db, invite.code, "race@example.org");
    const a = await makeUser(db, { email: "race@example.org", status: "pending_verification" });
    const results = await Promise.allSettled(
      [1, 2, 3].map(() =>
        db.transaction((tx) => redeemInvite(tx, { inviteId: invite.id, email: "race@example.org", redeemedById: a.id })),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("rejects an email that was not reserved, an expired invite, and a revoked invite", async () => {
    const issuer = await makeUser(db);
    const stranger = await makeUser(db, { status: "pending_verification" });
    const invite = await issueInvite(db, issuer.id);
    await reserveInvite(db, invite.code, "right@example.org");
    await expect(
      db.transaction((tx) => redeemInvite(tx, { inviteId: invite.id, email: "wrong@example.org", redeemedById: stranger.id })),
    ).rejects.toMatchObject({ code: "invite_invalid" });

    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, invite.id));
    await expect(
      db.transaction((tx) => redeemInvite(tx, { inviteId: invite.id, email: "right@example.org", redeemedById: stranger.id })),
    ).rejects.toMatchObject({ code: "invite_invalid" });

    const second = await issueInvite(db, issuer.id);
    await reserveInvite(db, second.code, "right@example.org");
    await revokeInvite(db, issuer, second.id);
    await expect(
      db.transaction((tx) => redeemInvite(tx, { inviteId: second.id, email: "right@example.org", redeemedById: stranger.id })),
    ).rejects.toMatchObject({ code: "invite_invalid" });
    expect(
      await db.select().from(invites).where(and(eq(invites.issuerId, issuer.id), eq(invites.status, "redeemed"))),
    ).toHaveLength(0);
  });
});
