import "server-only";
import { and, eq, gt, isNull, notLike, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  auditLog,
  entries,
  nameReviews,
  notificationPrefs,
  uploads,
  users,
  verifications,
  type Link,
} from "@/lib/db/schema";
import { isUniqueViolation } from "@/lib/db/errors";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { checkHandleAvailable, HANDLE_MESSAGES } from "./handles";
import { checkName } from "./names";
import { normalizeHandle, screenName } from "./screening";
import { cleanLegalName, cleanLinks, cleanProfileText, type LinkInput } from "./validate";

export const CHANGE_COOLDOWN_DAYS = 90;
const COOLDOWN_MS = CHANGE_COOLDOWN_DAYS * 86_400_000;

export type ProfileInput = {
  bio?: string | null;
  location?: string | null;
  pronouns?: string | null;
  links?: LinkInput[];
  currentProjectId?: string | null;
  avatarUploadId?: string | null;
};

/** Save the editable parts of a profile. Ownership of the avatar upload and current project is checked here. */
export async function updateProfile(db: Db, userId: string, input: ProfileInput): Promise<void> {
  const bio = cleanProfileText("Bio", input.bio, 280);
  const location = cleanProfileText("Location", input.location, 60);
  const pronouns = cleanProfileText("Pronouns", input.pronouns, 30);
  const links: Link[] = cleanLinks(input.links ?? []);

  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user) throw new UserError("Account not found.", "not_found");

    let currentProjectId: string | null = null;
    if (input.currentProjectId) {
      const [project] = await tx
        .select({ id: entries.id })
        .from(entries)
        .where(
          and(
            eq(entries.id, input.currentProjectId),
            eq(entries.authorId, userId),
            eq(entries.kind, "project"),
            isNull(entries.deletedAt),
          ),
        );
      if (!project) throw new UserError("Choose one of your own projects.", "invalid_project");
      currentProjectId = project.id;
    }

    let avatarUploadId: string | null = null;
    if (input.avatarUploadId) {
      const [upload] = await tx
        .select({ id: uploads.id, status: uploads.status })
        .from(uploads)
        .where(and(eq(uploads.id, input.avatarUploadId), eq(uploads.ownerId, userId), eq(uploads.purpose, "avatar")));
      if (!upload || upload.status === "rejected") throw new UserError("That image can’t be used.", "invalid_avatar");
      avatarUploadId = upload.id;
    }

    await tx.update(users).set({ bio, location, pronouns, links, currentProjectId, avatarUploadId }).where(eq(users.id, userId));
  });
}

/** When did this member last change their handle? Derived from the audit log (no extra column). */
export async function lastHandleChange(db: Db, userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: sql<Date | null>`max(${auditLog.createdAt})` })
    .from(auditLog)
    .where(and(eq(auditLog.actorId, userId), eq(auditLog.action, "user.handle_change")));
  return row?.at ? new Date(row.at) : null;
}

export function nextAllowedChange(last: Date | null): Date | null {
  if (!last) return null;
  const next = new Date(last.getTime() + COOLDOWN_MS);
  return next.getTime() > Date.now() ? next : null;
}

export async function changeHandle(db: Db, userId: string, rawHandle: string): Promise<{ handle: string }> {
  const handle = normalizeHandle(rawHandle);
  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      if (!user) throw new UserError("Account not found.", "not_found");
      if (user.handle === handle) return { handle };

      const [recent] = await tx
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.actorId, userId),
            eq(auditLog.action, "user.handle_change"),
            gt(auditLog.createdAt, sql`now() - interval '${sql.raw(String(CHANGE_COOLDOWN_DAYS))} days'`),
          ),
        )
        .limit(1);
      if (recent) throw new UserError(`You can change your handle once every ${CHANGE_COOLDOWN_DAYS} days.`, "cooldown");

      const availability = await checkHandleAvailable(tx, handle, userId);
      if (!availability.ok) throw new UserError(HANDLE_MESSAGES[availability.reason], "handle_unavailable");

      await tx.update(users).set({ handle }).where(eq(users.id, userId));
      if (availability.review) {
        await tx.insert(nameReviews).values({ userId, submittedName: `@${handle}`, reason: "screening" });
      }
      await audit(tx, userId, "user.handle_change", { type: "user", id: userId }, { from: user.handle, to: handle });
      return { handle };
    });
  } catch (err) {
    if (isUniqueViolation(err, "users_handle_unique")) throw new UserError(HANDLE_MESSAGES.unavailable, "handle_unavailable");
    throw err;
  }
}

/**
 * Official name change: once every 90 days, always re-checked. If a linked account already reports this name it is
 * approved at once; otherwise an administrator or moderator reviews it (never auto-rejected).
 */
export async function changeName(db: Db, userId: string, rawName: string): Promise<{ nameStatus: "auto_ok" | "pending" }> {
  const legalName = cleanLegalName(rawName);
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user) throw new UserError("Account not found.", "not_found");
    if (user.legalName === legalName) return { nameStatus: user.nameStatus === "pending" ? "pending" : "auto_ok" };
    if (user.nameChangedAt && user.nameChangedAt.getTime() + COOLDOWN_MS > Date.now()) {
      throw new UserError(`You can change your name once every ${CHANGE_COOLDOWN_DAYS} days.`, "cooldown");
    }

    const linked = await tx.select({ name: verifications.providerName }).from(verifications).where(eq(verifications.userId, userId));
    const providerNames = linked.map((v) => v.name).filter((n): n is string => Boolean(n));
    const check = checkName(legalName, providerNames);
    const flagged = screenName(legalName).review;
    const nameStatus = check.status === "match" && !flagged ? "auto_ok" : "pending";

    await tx.update(users).set({ legalName, nameChangedAt: new Date(), nameStatus }).where(eq(users.id, userId));
    // Anything still pending about the old name is superseded. A review of the handle (`@handle`) is not about the name.
    await tx
      .update(nameReviews)
      .set({ status: "rejected", reviewedAt: new Date() })
      .where(and(eq(nameReviews.userId, userId), eq(nameReviews.status, "pending"), notLike(nameReviews.submittedName, "@%")));
    if (nameStatus === "pending") {
      await tx.insert(nameReviews).values({ userId, submittedName: legalName, providerNames, reason: "name_change" });
      if (flagged) await tx.insert(nameReviews).values({ userId, submittedName: legalName, providerNames, reason: "screening" });
    }
    await audit(tx, userId, "user.name_change", { type: "user", id: userId }, { from: user.legalName, to: legalName, nameStatus });
    return { nameStatus };
  });
}

export type DigestPref = "off" | "daily" | "weekly";

export async function getDigestPref(db: Db, userId: string): Promise<DigestPref> {
  const [row] = await db.select({ v: notificationPrefs.emailDigest }).from(notificationPrefs).where(eq(notificationPrefs.userId, userId));
  const v = row?.v;
  return v === "off" || v === "weekly" ? v : "daily";
}

export async function setDigestPref(db: Db, userId: string, value: string): Promise<void> {
  if (value !== "off" && value !== "daily" && value !== "weekly") throw new UserError("Choose off, daily or weekly.", "invalid");
  await db
    .insert(notificationPrefs)
    .values({ userId, emailDigest: value })
    .onConflictDoUpdate({ target: notificationPrefs.userId, set: { emailDigest: value, updatedAt: new Date() } });
}
