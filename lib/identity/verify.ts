import "server-only";
import { and, count, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  domainClaims,
  nameReviews,
  users,
  verifications,
  type Verification,
} from "@/lib/db/schema";
import { devAuthEnabled } from "@/lib/env";
import { isUniqueViolation } from "@/lib/db/errors";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { checkDomainOwnership, claimInstructions, fetchHomepageText, newClaimToken } from "./domain";
import { checkName, textContainsName } from "./names";
import { normalizeDomain } from "./safe-fetch";
import { AUDITED_VERIFY_ERRORS, VERIFY_ERRORS, type VerifyErrorSlug } from "./verify-errors";

export type Provider = "github" | "orcid" | "domain";

export const PROVIDER_LABEL: Record<Provider, string> = {
  github: "GitHub",
  orcid: "ORCID",
  domain: "domain",
};

export type RecordVerificationInput = {
  userId: string;
  provider: Provider;
  externalId: string;
  handle?: string | null;
  profileUrl?: string | null;
  providerName?: string | null;
};

export type RecordVerificationResult = {
  alreadyLinked: boolean;
  nameStatus: "unchecked" | "auto_ok" | "pending" | "approved" | "rejected";
};

const MACHINE_REVIEW_REASONS = ["provider_mismatch", "no_provider_name"];

function alreadyUsed(provider: Provider) {
  return new UserError(
    `That ${PROVIDER_LABEL[provider]} account is already linked to another member.`,
    "already_used",
  );
}

/**
 * Record a verified credential (SPEC §3.1). In one transaction:
 *  - one external identity can verify one member (unique per provider + external id)
 *  - name check: a match auto-approves; a mismatch or a provider with no name opens a review, never a rejection
 *  - the member's first verification earns the checkmark (members are active from registration; verifying is optional)
 */
export async function recordVerification(db: Db, input: RecordVerificationInput): Promise<RecordVerificationResult> {
  const providerName = input.providerName?.trim() || null;
  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, input.userId)).for("update");
      if (!user || user.status === "deleted") throw new UserError("Account not found.", "not_found");
      if (user.status === "suspended" || user.status === "banned") {
        throw new UserError("This account can’t add verifications right now.", "not_allowed");
      }

      const [existing] = await tx
        .select()
        .from(verifications)
        .where(and(eq(verifications.provider, input.provider), eq(verifications.externalId, input.externalId)));
      if (existing && existing.userId !== user.id) throw alreadyUsed(input.provider);
      if (existing) {
        await tx
          .update(verifications)
          .set({ handle: input.handle ?? existing.handle, profileUrl: input.profileUrl ?? existing.profileUrl, providerName: providerName ?? existing.providerName })
          .where(eq(verifications.id, existing.id));
        return { alreadyLinked: true, nameStatus: user.nameStatus };
      }

      const [created] = await tx
        .insert(verifications)
        .values({
          userId: user.id,
          provider: input.provider,
          externalId: input.externalId,
          handle: input.handle ?? null,
          profileUrl: input.profileUrl ?? null,
          providerName,
        })
        .returning();

      // ---- name consistency
      let nameStatus = user.nameStatus;
      if (nameStatus === "unchecked" || nameStatus === "pending") {
        const check = checkName(user.legalName, [providerName]);
        if (check.status === "match") {
          // Only the reviews this match answers: the ones about the current legal name that were opened because no account
          // matched it. A review for a handle, or one opened by screening the name itself, is a different question.
          await tx
            .update(nameReviews)
            .set({ status: "approved", reviewedAt: new Date() })
            .where(
              and(
                eq(nameReviews.userId, user.id),
                eq(nameReviews.status, "pending"),
                eq(nameReviews.submittedName, user.legalName),
                inArray(nameReviews.reason, [...MACHINE_REVIEW_REASONS, "name_change"]),
              ),
            );
          const [stillOpen] = await tx
            .select({ id: nameReviews.id })
            .from(nameReviews)
            .where(and(eq(nameReviews.userId, user.id), eq(nameReviews.status, "pending"), eq(nameReviews.submittedName, user.legalName)))
            .limit(1);
          if (!stillOpen) {
            nameStatus = "auto_ok";
            await tx.update(users).set({ nameStatus }).where(eq(users.id, user.id));
          }
        } else if (nameStatus === "unchecked") {
          nameStatus = "pending";
          await tx.update(users).set({ nameStatus }).where(eq(users.id, user.id));
          await tx.insert(nameReviews).values({
            userId: user.id,
            submittedName: user.legalName,
            providerNames: providerName ? [providerName] : [],
            reason: providerName ? "provider_mismatch" : "no_provider_name",
          });
        } else if (providerName) {
          // Already pending: show the reviewer every name the member's accounts report.
          const open = await tx
            .select()
            .from(nameReviews)
            .where(
              and(
                eq(nameReviews.userId, user.id),
                eq(nameReviews.status, "pending"),
                inArray(nameReviews.reason, MACHINE_REVIEW_REASONS),
              ),
            );
          for (const review of open) {
            if (!review.providerNames.includes(providerName)) {
              await tx
                .update(nameReviews)
                .set({ providerNames: [...review.providerNames, providerName], reason: "provider_mismatch" })
                .where(eq(nameReviews.id, review.id));
            }
          }
        }
      }

      await audit(tx, user.id, "verification.add", { type: "verification", id: created.id }, { provider: input.provider });
      return { alreadyLinked: false, nameStatus };
    });
  } catch (err) {
    if (isUniqueViolation(err, "verifications_provider_external_uq")) throw alreadyUsed(input.provider);
    throw err;
  }
}

/**
 * Note a failed GitHub or ORCID connection in the audit log (`verification.fail`) so administrators can see what is going
 * wrong (the member sees the same code, e.g. "Error V110"). Only failures on our side or in the provider setup are
 * recorded, not a member pressing Cancel. Best effort: rate limited per member and it never throws, so a problem here
 * cannot turn a failed connection into a worse one. `detail` is our own text or an error type, never a driver message.
 */
export async function recordVerifyFailure(db: Db, userId: string, provider: "github" | "orcid", slug: VerifyErrorSlug, detail?: string): Promise<void> {
  if (!AUDITED_VERIFY_ERRORS.includes(slug)) return;
  try {
    await rateLimit(db, "profile", userId);
    const code = VERIFY_ERRORS[slug].code;
    await audit(db, userId, "verification.fail", undefined, {
      provider,
      code,
      detail: detail ?? null,
      reason: `${code} ${PROVIDER_LABEL[provider]}: ${detail ?? VERIFY_ERRORS[slug].meaning}`,
    });
  } catch (err) {
    console.warn("verify: could not record a failure", err instanceof Error ? err.name : "error");
  }
}

/**
 * Disconnect one verified GitHub or ORCID account from a member (by its row, so only the owner can remove it). The
 * external account is then free to verify any member again, which is how an account connected to the wrong member is
 * moved. In one transaction:
 *  - the checkmark follows the rows (it exists while any verification does), so it goes when the last one goes
 *  - a name the system approved because a connected account matched it (`auto_ok`) is only as good as that account:
 *    it is rechecked against what remains and goes back to `unchecked` when nothing matches. A moderator's decision
 *    (`approved`, `rejected`) and an open review (`pending`) are never touched here.
 * Domains are not removed here: they are managed through their claims.
 */
export async function removeVerification(
  db: Db,
  userId: string,
  verificationId: string,
): Promise<{ provider: Provider; remaining: number; nameStatus: RecordVerificationResult["nameStatus"] }> {
  await rateLimit(db, "profile", userId);
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user) throw new UserError("Account not found.", "not_found");
    const [row] = await tx
      .select()
      .from(verifications)
      .where(and(eq(verifications.id, verificationId), eq(verifications.userId, userId)));
    if (!row) throw new UserError("That account is already disconnected.", "not_found");
    if (row.provider === "domain") throw new UserError("A verified domain can’t be disconnected here.", "not_allowed");

    await tx.delete(verifications).where(eq(verifications.id, row.id));
    const left = await tx.select({ name: verifications.providerName }).from(verifications).where(eq(verifications.userId, userId));

    let nameStatus = user.nameStatus;
    if (nameStatus === "auto_ok" && checkName(user.legalName, left.map((v) => v.name)).status !== "match") {
      nameStatus = "unchecked";
      await tx.update(users).set({ nameStatus }).where(eq(users.id, userId));
    }

    await audit(tx, userId, "verification.remove", { type: "verification", id: row.id }, { provider: row.provider });
    return { provider: row.provider, remaining: left.length, nameStatus };
  });
}

export async function listVerifications(db: Db, userId: string): Promise<Verification[]> {
  return db.select().from(verifications).where(eq(verifications.userId, userId)).orderBy(verifications.verifiedAt);
}

// ---------------------------------------------------------------- domains
const MAX_OPEN_CLAIMS = 5;

export type DomainClaimView = {
  id: string;
  domain: string;
  instructions: ReturnType<typeof claimInstructions>;
  lastCheckedAt: Date | null;
  lastError: string | null;
};

function claimView(row: typeof domainClaims.$inferSelect): DomainClaimView {
  return {
    id: row.id,
    domain: row.domain,
    instructions: claimInstructions(row.domain, row.token),
    lastCheckedAt: row.lastCheckedAt,
    lastError: row.lastError,
  };
}

export async function listDomainClaims(db: Db, userId: string): Promise<DomainClaimView[]> {
  const rows = await db.select().from(domainClaims).where(eq(domainClaims.userId, userId)).orderBy(domainClaims.createdAt);
  return rows.map(claimView);
}

export async function createDomainClaim(db: Db, userId: string, rawDomain: string): Promise<DomainClaimView> {
  const domain = normalizeDomain(rawDomain);
  if (!domain) throw new UserError("Enter a domain like example.com. Addresses on private networks can’t be verified.", "invalid_domain");
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, userId)).for("update");
    if (!user || (user.status !== "active" && user.status !== "pending_verification")) {
      throw new UserError("This account can’t add verifications right now.", "not_allowed");
    }
    const [taken] = await tx
      .select({ id: verifications.id })
      .from(verifications)
      .where(and(eq(verifications.provider, "domain"), eq(verifications.externalId, domain)));
    if (taken) throw new UserError("That domain is already linked to a member.", "already_used");

    const [existing] = await tx
      .select()
      .from(domainClaims)
      .where(and(eq(domainClaims.userId, userId), eq(domainClaims.domain, domain)));
    if (existing) return claimView(existing);

    const [{ n }] = await tx.select({ n: count() }).from(domainClaims).where(eq(domainClaims.userId, userId));
    if (n >= MAX_OPEN_CLAIMS) throw new UserError("Remove an unfinished domain before adding another.", "too_many");

    const [row] = await tx.insert(domainClaims).values({ userId, domain, token: newClaimToken() }).returning();
    return claimView(row);
  });
}

export async function deleteDomainClaim(db: Db, userId: string, claimId: string): Promise<void> {
  await db.delete(domainClaims).where(and(eq(domainClaims.id, claimId), eq(domainClaims.userId, userId)));
}

/** Check a claim now: DNS TXT or /.well-known file. On success records the verification (and checks the name on the homepage). */
export async function runDomainCheck(db: Db, userId: string, claimId: string): Promise<RecordVerificationResult> {
  await rateLimit(db, "domainCheck", userId);
  const [claim] = await db
    .select()
    .from(domainClaims)
    .where(and(eq(domainClaims.id, claimId), eq(domainClaims.userId, userId)));
  if (!claim) throw new UserError("That domain claim no longer exists.", "not_found");
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new UserError("Account not found.", "not_found");

  const result = await checkDomainOwnership(claim.domain, claim.token);
  if (!result.ok) {
    const message =
      result.reason === "unreachable"
        ? `We couldn’t reach ${claim.domain} over HTTPS and found no DNS record yet. DNS changes can take a few minutes.`
        : `We reached ${claim.domain} but didn’t find the verification record. DNS changes can take a few minutes.`;
    await db.update(domainClaims).set({ lastCheckedAt: new Date(), lastError: message }).where(eq(domainClaims.id, claim.id));
    throw new UserError(message, "not_verified");
  }

  // Name check: does the page show the member's name? Best effort; absence just routes to review.
  let providerName: string | null = null;
  try {
    const text = await fetchHomepageText(claim.domain);
    if (text && textContainsName(text, user.legalName)) providerName = user.legalName;
  } catch {
    providerName = null;
  }

  const recorded = await recordVerification(db, {
    userId,
    provider: "domain",
    externalId: claim.domain,
    handle: claim.domain,
    profileUrl: `https://${claim.domain}`,
    providerName,
  });
  await db.delete(domainClaims).where(eq(domainClaims.id, claim.id));
  return recorded;
}

// ---------------------------------------------------------------- development only
/**
 * Development auth only: a fake domain verification so local accounts can be activated without a real credential.
 * Throws unless dev auth is enabled (never when Clerk is configured or in production).
 */
export async function recordDevVerification(db: Db, userId: string): Promise<RecordVerificationResult> {
  if (!devAuthEnabled) throw new UserError("Not available.", "not_allowed");
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new UserError("Account not found.", "not_found");
  return recordVerification(db, {
    userId,
    provider: "domain",
    externalId: `${user.memberNo}.localhost`,
    handle: "localhost",
    profileUrl: "http://localhost",
    providerName: user.legalName,
  });
}
