import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { domainClaims, nameReviews, notifications, users, verifications } from "@/lib/db/schema";
import { __setLookupForTests, __setTxtForTests } from "./safe-fetch";
import {
  createDomainClaim,
  deleteDomainClaim,
  listDomainClaims,
  recordDevVerification,
  recordVerification,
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
