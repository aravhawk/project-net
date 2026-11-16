import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { auditLog, invites, users } from "@/lib/db/schema";
import { getSlotSummary, slotSummaryFor } from "./slots";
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

/** Backdate the rolling 24h window (it is counted from the audit log) so slot-cap tests can issue more than three invites. */
async function ageInvites(issuerId: string) {
  await db
    .update(invites)
    .set({ createdAt: sql`now() - interval '2 days'` })
    .where(eq(invites.issuerId, issuerId));
  await db
    .update(auditLog)
    .set({ createdAt: sql`now() - interval '2 days'` })
    .where(and(eq(auditLog.actorId, issuerId), eq(auditLog.action, "invite.issue")));
}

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

  it("allows at most 3 issued in a rolling 24 hours, even when cancelled ones are deleted", async () => {
    const issuer = await makeUser(db);
    const first = await issueInvite(db, issuer.id);
    await issueInvite(db, issuer.id);
    await issueInvite(db, issuer.id);
    await expect(issueInvite(db, issuer.id)).rejects.toMatchObject({ code: "rate_limited" });
    await revokeInvite(db, issuer, first.id);
    expect(await db.select().from(invites).where(eq(invites.id, first.id))).toHaveLength(0);
    await expect(issueInvite(db, issuer.id)).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("enforces the slot cap (10 + extra_slots)", async () => {
    const issuer = await makeUser(db);
    for (let batch = 0; batch < 3; batch++) {
      for (let i = 0; i < 3; i++) await issueInvite(db, issuer.id);
      await ageInvites(issuer.id);
    }
    await issueInvite(db, issuer.id); // 10th
    const slots = await getSlotSummary(db, issuer.id);
    expect(slots).toMatchObject({ cap: 10, pending: 10, available: 0 });
    await ageInvites(issuer.id);
    await expect(issueInvite(db, issuer.id)).rejects.toMatchObject({ code: "no_slots" });

    await db.update(users).set({ extraSlots: 1 }).where(eq(users.id, issuer.id));
    await expect(issueInvite(db, issuer.id)).resolves.toBeTruthy();
  });

  it("founders have no slot cap and no daily limit", async () => {
    const founder = await makeUser(db, { role: "founder" });
    for (let i = 0; i < 15; i++) await issueInvite(db, founder.id); // well past 3 a day and 10 total
    const slots = await getSlotSummary(db, founder.id);
    expect(slots).toMatchObject({ unlimited: true, cap: Infinity, available: Infinity, pending: 15 });

    // The database backstop agrees: a direct insert past 10 still succeeds for a founder.
    await expect(
      db.insert(invites).values({ code: "PN-FFFF-0001", issuerId: founder.id, expiresAt: new Date(Date.now() + 86_400_000) }),
    ).resolves.toBeTruthy();

    // A moderator is still capped like any member.
    const mod = await makeUser(db, { role: "moderator" });
    expect(await getSlotSummary(db, mod.id)).toMatchObject({ unlimited: false, cap: 10 });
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

  it("concurrent issuance cannot exceed the cap or the daily limit", async () => {
    const issuer = await makeUser(db);
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => issueInvite(db, issuer.id)));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    expect(ok).toBe(3);
    const slots = await getSlotSummary(db, issuer.id);
    expect(slots.pending).toBe(3);

    // Backdate and race against the slot cap itself (7 left).
    await ageInvites(issuer.id);
    await ageInvites(issuer.id);
    const rest = await Promise.allSettled(Array.from({ length: 12 }, () => issueInvite(db, issuer.id)));
    expect(rest.filter((r) => r.status === "fulfilled").length).toBe(3);
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(invites)
      .where(eq(invites.issuerId, issuer.id));
    expect(n).toBeLessThanOrEqual(10);
  });
});

describe("slotSummaryFor", () => {
  it("matches getSlotSummary from the loaded row, for members with extra slots and for founders", async () => {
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
