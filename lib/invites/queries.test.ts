import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { invites, verifications } from "@/lib/db/schema";
import { issueInvite, revokeInvite } from "./service";
import { listInvitees, listMyInvites } from "./queries";
import { allowAttempt, clientKey } from "./throttle";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

describe("listMyInvites", () => {
  it("shows only live invitations (waiting and accepted); cancelled and expired ones are gone", async () => {
    const me = await makeUser(db);
    const other = await makeUser(db);
    const open = await issueInvite(db, me.id, { email: "ada@example.com", note: "Robotics lab" });
    const stale = await issueInvite(db, me.id, {});
    const revoked = await issueInvite(db, me.id, {});
    await issueInvite(db, other.id, {});
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, stale.id));
    await revokeInvite(db, { id: me.id, role: "member" }, revoked.id);

    const mine = await listMyInvites(db, me.id);
    // The expired-but-not-yet-swept one is hidden at once, and the cancelled one no longer exists.
    expect(mine.map((i) => i.id)).toEqual([open.id]);
    expect(mine[0]).toMatchObject({ status: "open", boundEmail: "ada@example.com", note: "Robotics lab", redeemedBy: null });
    expect(await db.select().from(invites).where(eq(invites.id, revoked.id))).toHaveLength(0);
    expect(stale.id).toBeTruthy();
  });

  it("names the member who redeemed an invitation, and lists direct invitees", async () => {
    const me = await makeUser(db);
    const invite = await issueInvite(db, me.id, {});
    const joined = await makeUser(db, { legalName: "Grace Hopper", handle: "grace_h", invitedById: me.id, inviteId: invite.id });
    await db.update(invites).set({ status: "redeemed", redeemedById: joined.id, redeemedAt: new Date() }).where(eq(invites.id, invite.id));
    const pending = await makeUser(db, { onboardedAt: null, invitedById: me.id });
    await makeUser(db); // unrelated member

    const [row] = await listMyInvites(db, me.id);
    expect(row.status).toBe("redeemed");
    expect(row.redeemedBy).toEqual({ handle: "grace_h", legalName: "Grace Hopper", verified: false });

    const invitees = await listInvitees(db, me.id);
    expect(invitees.map((i) => i.id).sort()).toEqual([joined.id, pending.id].sort());
    expect(invitees.find((i) => i.id === pending.id)?.settingUp).toBe(true);
    expect(invitees.find((i) => i.id === joined.id)?.settingUp).toBe(false);

    // The checkmark follows any one verification (GitHub, ORCID or a domain), for the people you invited too.
    expect(invitees.find((i) => i.id === joined.id)?.verified).toBe(false);
    await db.insert(verifications).values({ userId: joined.id, provider: "orcid", externalId: "0000-0002-1825-0097" });
    expect((await listInvitees(db, me.id)).find((i) => i.id === joined.id)?.verified).toBe(true);
    expect((await listMyInvites(db, me.id))[0].redeemedBy?.verified).toBe(true);
  });
});

describe("join throttle", () => {
  it("allows up to the limit in a window, then refuses", async () => {
    const limit = { max: 3, windowSec: 3600 };
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await allowAttempt(db, "join-test", "client-a", limit));
    expect(results).toEqual([true, true, true, false, false]);
    expect(await allowAttempt(db, "join-test", "client-b", limit)).toBe(true);
  });

  it("keys on a salted hash of the address, never the raw IP", () => {
    const a = clientKey(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }));
    const b = clientKey(new Headers({ "x-forwarded-for": "203.0.113.8" }));
    expect(a).not.toContain("203.0.113.7");
    expect(a).not.toBe(b);
    expect(a).toBe(clientKey(new Headers({ "x-forwarded-for": "203.0.113.7" })));
    expect(clientKey(new Headers())).toBe(clientKey(new Headers()));
  });
});
