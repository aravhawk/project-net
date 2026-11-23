import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { auditLog, domainClaims, nameReviews, notifications, users, verifications } from "@/lib/db/schema";
import { loadMemberRef } from "@/lib/members/refs";
import { LIMITS } from "@/lib/rate-limit";
import { __setLookupForTests, __setTxtForTests } from "./safe-fetch";
import {
  createDomainClaim,
  deleteDomainClaim,
  listDomainClaims,
  listVerifications,
  recordDevVerification,
  recordVerification,
  recordVerifyFailure,
  removeVerification,
  runDomainCheck,
} from "./verify";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});
afterEach(() => {
  __setLookupForTests(null);
  __setTxtForTests(null);
});

/** A registered, active member with nothing verified yet (verification is optional and only earns the checkmark). */
async function pendingMember(overrides: Partial<typeof users.$inferInsert> = {}) {
  const inviter = await makeUser(db);
  const member = await makeUser(db, {
    onboardedAt: null,
    legalName: "Ada Lovelace",
    invitedById: inviter.id,
    ...overrides,
  });
  return { inviter, member };
}

describe("recordVerification", () => {
  it("earns the checkmark, and approves a matching name", async () => {
    const { inviter, member } = await pendingMember();
    const result = await recordVerification(db, {
      userId: member.id,
      provider: "github",
      externalId: "1001",
      handle: "ada",
      providerName: "Ada Lovelace",
    });
    expect(result).toMatchObject({ alreadyLinked: false, nameStatus: "auto_ok" });

    const [after] = await db.select().from(users).where(eq(users.id, member.id));
    expect(after.status).toBe("active"); // unchanged: members are active from registration
    expect(after.nameStatus).toBe("auto_ok");
    // Verifying does not notify the inviter (that happens at registration).
    const joined = await db.select().from(notifications).where(and(eq(notifications.userId, inviter.id), eq(notifications.type, "invitee_joined")));
    expect(joined).toHaveLength(0);
    const [v] = await db.select().from(verifications).where(eq(verifications.userId, member.id));
    expect(v.provider).toBe("github");
  });

  it("opens a review instead of rejecting when the provider name differs", async () => {
    const { member } = await pendingMember();
    const result = await recordVerification(db, {
      userId: member.id,
      provider: "github",
      externalId: "1002",
      providerName: "Grace Hopper",
    });
    expect(result).toMatchObject({ nameStatus: "pending" });
    const reviews = await db.select().from(nameReviews).where(eq(nameReviews.userId, member.id));
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ reason: "provider_mismatch", status: "pending", providerNames: ["Grace Hopper"] });
  });

  it("opens a no_provider_name review when the provider reports no name", async () => {
    const { member } = await pendingMember();
    await recordVerification(db, { userId: member.id, provider: "orcid", externalId: "0000-0001-2345-6789", providerName: null });
    const [review] = await db.select().from(nameReviews).where(eq(nameReviews.userId, member.id));
    expect(review.reason).toBe("no_provider_name");
  });

  it("approves a pending review when a later account matches the name", async () => {
    const { member } = await pendingMember();
    await recordVerification(db, { userId: member.id, provider: "github", externalId: "1003", providerName: "Someone Else" });
    const second = await recordVerification(db, { userId: member.id, provider: "orcid", externalId: "0000-0002-0000-0001", providerName: "Lovelace, Ada" });
    expect(second.nameStatus).toBe("auto_ok");
    const [review] = await db.select().from(nameReviews).where(eq(nameReviews.userId, member.id));
    expect(review.status).toBe("approved");
  });

  it("leaves the reviews it does not answer open: a handle review, and a screening review of the name itself (#31)", async () => {
    const { member } = await pendingMember({ nameStatus: "pending" });
    await db.insert(nameReviews).values([
      { userId: member.id, submittedName: "@ada_l", reason: "screening" },
      { userId: member.id, submittedName: "Ada Lovelace", reason: "provider_mismatch", providerNames: ["Someone Else"] },
    ]);
    const first = await recordVerification(db, { userId: member.id, provider: "github", externalId: "2001", providerName: "Ada Lovelace" });
    expect(first.nameStatus).toBe("auto_ok");
    const status = async () => Object.fromEntries((await db.select().from(nameReviews).where(eq(nameReviews.userId, member.id))).map((r) => [r.reason + ":" + r.submittedName, r.status]));
    expect(await status()).toEqual({ "screening:@ada_l": "pending", "provider_mismatch:Ada Lovelace": "approved" });

    const { member: flagged } = await pendingMember({ nameStatus: "pending", email: "flagged@example.org", handle: "flagged_one" });
    await db.insert(nameReviews).values({ userId: flagged.id, submittedName: "Ada Lovelace", reason: "screening" });
    const second = await recordVerification(db, { userId: flagged.id, provider: "github", externalId: "2002", providerName: "Ada Lovelace" });
    expect(second.nameStatus).toBe("pending");
    expect((await db.select().from(nameReviews).where(eq(nameReviews.userId, flagged.id)))[0].status).toBe("pending");
  });

  it("does not notify the inviter on any verification", async () => {
    const { inviter, member } = await pendingMember();
    await recordVerification(db, { userId: member.id, provider: "github", externalId: "1004", providerName: "Ada Lovelace" });
    const second = await recordVerification(db, { userId: member.id, provider: "orcid", externalId: "0000-0002-0000-0002", providerName: "Ada Lovelace" });
    expect(second.alreadyLinked).toBe(false);
    const joined = await db.select().from(notifications).where(and(eq(notifications.userId, inviter.id), eq(notifications.type, "invitee_joined")));
    expect(joined).toHaveLength(0);
  });

  it("lets one external account verify only one member", async () => {
    const a = await pendingMember();
    const b = await pendingMember();
    await recordVerification(db, { userId: a.member.id, provider: "github", externalId: "2000", providerName: "Ada Lovelace" });
    await expect(
      recordVerification(db, { userId: b.member.id, provider: "github", externalId: "2000", providerName: "Ada Lovelace" }),
    ).rejects.toMatchObject({ code: "already_used" });
    const [still] = await db.select().from(users).where(eq(users.id, b.member.id));
    expect(await db.select().from(verifications).where(eq(verifications.userId, b.member.id))).toHaveLength(0);
    expect(still.status).toBe("active");
  });

  it("is idempotent for the same member and account", async () => {
    const { member } = await pendingMember();
    await recordVerification(db, { userId: member.id, provider: "github", externalId: "3000", providerName: "Ada Lovelace" });
    const again = await recordVerification(db, { userId: member.id, provider: "github", externalId: "3000", providerName: "Ada Lovelace" });
    expect(again).toMatchObject({ alreadyLinked: true });
    const rows = await db.select().from(verifications).where(eq(verifications.userId, member.id));
    expect(rows).toHaveLength(1);
  });

  it("refuses suspended and banned members", async () => {
    const { member } = await pendingMember({ status: "suspended" });
    await expect(recordVerification(db, { userId: member.id, provider: "github", externalId: "4000" })).rejects.toMatchObject({ code: "not_allowed" });
  });
});

describe("removeVerification", () => {
  const link = (userId: string, provider: "github" | "orcid", externalId: string, providerName: string | null = "Ada Lovelace") =>
    recordVerification(db, { userId, provider, externalId, handle: `h${externalId}`, providerName });
  const rowId = async (userId: string, provider: "github" | "orcid") =>
    (await db.select().from(verifications).where(and(eq(verifications.userId, userId), eq(verifications.provider, provider))))[0].id;
  const nameStatus = async (userId: string) => (await db.select().from(users).where(eq(users.id, userId)))[0].nameStatus;

  it("moves an account that was connected to the wrong member", async () => {
    const wrong = await pendingMember();
    const right = await pendingMember();
    await link(wrong.member.id, "github", "5000");
    // The right member cannot connect it while the wrong member holds it.
    await expect(link(right.member.id, "github", "5000")).rejects.toMatchObject({ code: "already_used" });

    await removeVerification(db, wrong.member.id, await rowId(wrong.member.id, "github"));
    await expect(link(right.member.id, "github", "5000")).resolves.toMatchObject({ alreadyLinked: false });

    expect(await db.select().from(verifications).where(eq(verifications.userId, wrong.member.id))).toHaveLength(0);
    expect(await db.select().from(verifications).where(eq(verifications.userId, right.member.id))).toHaveLength(1);
  });

  it("the checkmark follows the rows: it stays while one is left and goes with the last", async () => {
    const { member } = await pendingMember();
    await link(member.id, "github", "5001");
    await link(member.id, "orcid", "0000-0001-0000-0001");
    expect((await loadMemberRef(db, member.id))?.verified).toBe(true);

    const first = await removeVerification(db, member.id, await rowId(member.id, "github"));
    expect(first).toMatchObject({ provider: "github", remaining: 1 });
    expect((await loadMemberRef(db, member.id))?.verified).toBe(true);

    const last = await removeVerification(db, member.id, await rowId(member.id, "orcid"));
    expect(last.remaining).toBe(0);
    expect((await loadMemberRef(db, member.id))?.verified).toBe(false);
  });

  it("takes back a name the system approved when no connected account matches it any more", async () => {
    const { member } = await pendingMember();
    await link(member.id, "github", "5002", "Ada Lovelace");
    expect(await nameStatus(member.id)).toBe("auto_ok");
    const out = await removeVerification(db, member.id, await rowId(member.id, "github"));
    expect(out.nameStatus).toBe("unchecked");
    expect(await nameStatus(member.id)).toBe("unchecked");
  });

  it("keeps the approved name while another connected account still matches it", async () => {
    const { member } = await pendingMember();
    await link(member.id, "github", "5003", "Ada Lovelace");
    await link(member.id, "orcid", "0000-0001-0000-0003", "Lovelace, Ada");
    await removeVerification(db, member.id, await rowId(member.id, "github"));
    expect(await nameStatus(member.id)).toBe("auto_ok");
  });

  it("never touches a moderator's decision or an open review", async () => {
    for (const status of ["approved", "rejected", "pending"] as const) {
      const { member } = await pendingMember({ nameStatus: status });
      await link(member.id, "github", `6${status}`, "Grace Hopper");
      await db.update(users).set({ nameStatus: status }).where(eq(users.id, member.id));
      await removeVerification(db, member.id, await rowId(member.id, "github"));
      expect(await nameStatus(member.id), status).toBe(status);
    }
  });

  it("only the owner can disconnect, and a second attempt reports it is already gone", async () => {
    const owner = await pendingMember();
    const other = await pendingMember();
    await link(owner.member.id, "github", "7000");
    const id = await rowId(owner.member.id, "github");
    await expect(removeVerification(db, other.member.id, id)).rejects.toMatchObject({ code: "not_found" });
    expect(await db.select().from(verifications).where(eq(verifications.userId, owner.member.id))).toHaveLength(1);

    await removeVerification(db, owner.member.id, id);
    await expect(removeVerification(db, owner.member.id, id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("does not remove a verified domain, which is managed through its claim", async () => {
    const { member } = await pendingMember();
    await recordVerification(db, { userId: member.id, provider: "domain", externalId: "example.org", providerName: null });
    const [row] = await db.select().from(verifications).where(eq(verifications.userId, member.id));
    await expect(removeVerification(db, member.id, row.id)).rejects.toMatchObject({ code: "not_allowed" });
    expect(await db.select().from(verifications).where(eq(verifications.userId, member.id))).toHaveLength(1);
  });

  it("records who disconnected which kind of account in the audit log, without the external handle (#45)", async () => {
    const { member } = await pendingMember();
    await link(member.id, "orcid", "0000-0001-0000-0008");
    await removeVerification(db, member.id, await rowId(member.id, "orcid"));
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.actorId, member.id), eq(auditLog.action, "verification.remove")));
    expect(entry.meta).toEqual({ provider: "orcid" });
  });

  it("adds nothing to an account that was erased while the connection was in flight (#32)", async () => {
    const { member } = await pendingMember();
    await db.update(users).set({ status: "deleted" }).where(eq(users.id, member.id));
    await expect(recordVerification(db, { userId: member.id, provider: "github", externalId: "9901", handle: "ghost", providerName: "Ada Lovelace" })).rejects.toMatchObject({ code: "not_found" });
    expect(await db.select().from(verifications).where(eq(verifications.userId, member.id))).toEqual([]);
  });

  it("is rate limited per member", async () => {
    const { member } = await pendingMember();
    for (let i = 0; i < LIMITS.profile.max; i++) {
      await link(member.id, "github", `8${i}`);
      await removeVerification(db, member.id, await rowId(member.id, "github"));
    }
    await link(member.id, "github", "8999");
    await expect(removeVerification(db, member.id, await rowId(member.id, "github"))).rejects.toMatchObject({ code: "rate_limited" });
  });
});

describe("domain claims", () => {
  async function claimFor(userId: string, domain = "ada.dev") {
    const view = await createDomainClaim(db, userId, domain);
    const [row] = await db.select().from(domainClaims).where(eq(domainClaims.id, view.id));
    return { view, token: row.token };
  }

  it("normalizes the domain and returns instructions", async () => {
    const { member } = await pendingMember();
    const view = await createDomainClaim(db, member.id, " HTTPS://Ada.Dev/about ");
    expect(view.domain).toBe("ada.dev");
    expect(view.instructions.dnsName).toBe("_joinpn.ada.dev");
    expect(view.instructions.dnsValue).toMatch(/^pn-verify=[0-9a-f]{32}$/);
    expect(await listDomainClaims(db, member.id)).toHaveLength(1);
  });

  it("rejects private and malformed hosts", async () => {
    const { member } = await pendingMember();
    for (const bad of ["localhost", "10.0.0.5", "192.168.1.1", "http://169.254.169.254", "not a domain", "", "internal"]) {
      await expect(createDomainClaim(db, member.id, bad)).rejects.toMatchObject({ code: "invalid_domain" });
    }
  });

  it("returns the existing claim instead of making a second one", async () => {
    const { member } = await pendingMember();
    const a = await createDomainClaim(db, member.id, "ada.dev");
    const b = await createDomainClaim(db, member.id, "ada.dev");
    expect(b.id).toBe(a.id);
  });

  it("refuses a domain already verified by another member", async () => {
    const a = await pendingMember();
    const b = await pendingMember();
    await recordVerification(db, { userId: a.member.id, provider: "domain", externalId: "ada.dev", providerName: null });
    await expect(createDomainClaim(db, b.member.id, "ada.dev")).rejects.toMatchObject({ code: "already_used" });
  });

  it("verifies through DNS, queues a name review when the page cannot be read, and removes the claim", async () => {
    const { member } = await pendingMember();
    const { view, token } = await claimFor(member.id);
    __setTxtForTests(async () => [[`pn-verify=${token}`]]);
    // The home page fetch is refused (loopback), so no network is touched and no name is found.
    __setLookupForTests(async () => [{ address: "127.0.0.1", family: 4 }]);
    const result = await runDomainCheck(db, member.id, view.id);
    expect(result).toMatchObject({ nameStatus: "pending" });
    const [v] = await db.select().from(verifications).where(eq(verifications.userId, member.id));
    expect(v).toMatchObject({ provider: "domain", externalId: "ada.dev" });
    const [review] = await db.select().from(nameReviews).where(eq(nameReviews.userId, member.id));
    expect(review.reason).toBe("no_provider_name");
    expect(await db.select().from(domainClaims).where(eq(domainClaims.userId, member.id))).toHaveLength(0);
  });

  it("reports a missing record without verifying anything", async () => {
    const { member } = await pendingMember();
    const { view } = await claimFor(member.id);
    __setTxtForTests(async () => []);
    __setLookupForTests(async () => {
      throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    });
    await expect(runDomainCheck(db, member.id, view.id)).rejects.toMatchObject({ code: "not_verified" });
    const [claim] = await db.select().from(domainClaims).where(eq(domainClaims.id, view.id));
    expect(claim.lastError).toBeTruthy();
    expect(await db.select().from(verifications).where(eq(verifications.userId, member.id))).toHaveLength(0);
  });

  it("only the owner can check or delete a claim", async () => {
    const a = await pendingMember();
    const b = await pendingMember();
    const { view } = await claimFor(a.member.id);
    await expect(runDomainCheck(db, b.member.id, view.id)).rejects.toMatchObject({ code: "not_found" });
    await deleteDomainClaim(db, b.member.id, view.id);
    expect(await db.select().from(domainClaims).where(eq(domainClaims.id, view.id))).toHaveLength(1);
    await deleteDomainClaim(db, a.member.id, view.id);
    expect(await db.select().from(domainClaims).where(eq(domainClaims.id, view.id))).toHaveLength(0);
  });
});

describe("recordDevVerification", () => {
  it("is a fake domain verification under development auth", async () => {
    const { member } = await pendingMember();
    const result = await recordDevVerification(db, member.id);
    expect(result.alreadyLinked).toBe(false);
    const [v] = await db.select().from(verifications).where(eq(verifications.userId, member.id));
    expect(v.provider).toBe("domain");
    expect(v.externalId.endsWith(".localhost")).toBe(true);
  });
});

describe("recordVerifyFailure", () => {
  const failures = (userId: string) =>
    db.select().from(auditLog).where(and(eq(auditLog.actorId, userId), eq(auditLog.action, "verification.fail")));

  it("records a failure on our side with its code and what was seen", async () => {
    const { member } = await pendingMember();
    await recordVerifyFailure(db, member.id, "github", "rejected", "GitHub token exchange failed");
    const [entry] = await failures(member.id);
    expect(entry.meta).toMatchObject({ provider: "github", code: "V110", detail: "GitHub token exchange failed" });
  });

  it("does not record a member's own choices", async () => {
    const { member } = await pendingMember();
    for (const slug of ["denied", "state", "used"] as const) await recordVerifyFailure(db, member.id, "orcid", slug);
    expect(await failures(member.id)).toHaveLength(0);
  });

  it("is rate limited, and never throws when the limit is hit", async () => {
    const { member } = await pendingMember();
    for (let i = 0; i < LIMITS.profile.max + 3; i++) await recordVerifyFailure(db, member.id, "github", "failed", "Error");
    expect((await failures(member.id)).length).toBeLessThanOrEqual(LIMITS.profile.max);
  });
});

describe("listVerifications (what the callback checks before showing a spent sign-in code as success)", () => {
  it("shows a member's own provider and nobody else's", async () => {
    const { member } = await pendingMember();
    const { member: other } = await pendingMember();
    await recordVerification(db, { userId: member.id, provider: "github", externalId: "4242", handle: "ada", profileUrl: null, providerName: "Ada Lovelace" });
    expect((await listVerifications(db, member.id)).map((v) => v.provider)).toEqual(["github"]);
    expect(await listVerifications(db, other.id)).toEqual([]);
  });
});
