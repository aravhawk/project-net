import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { users, type User } from "@/lib/db/schema";
import { getIdentity, getIdentityProof } from "./identity";
import { isStaffRole } from "@/lib/roles";
import { activateLegacyPending } from "./legacy";

/**
 * Resolve the current member (our users row) for this request. Cached per request.
 * Pre-provisioned rows (administrators created by CLI with identity_id = null) are linked on first sign-in by verified, proven email.
 */
export const getViewer = cache(async (): Promise<User | null> => {
  const identity = await getIdentity();
  if (!identity) return null;
  const db = await getDb();
  const [row] = await db.select().from(users).where(eq(users.identityId, identity.id)).limit(1);
  // A tombstone ("Former member") is never a viewer, whatever session is presented.
  if (row) return row.status === "deleted" ? null : activateLegacyPending(db, row);
  // Linking hands this session a row someone prepared for an address, an administrator's most of all, so it takes the same
  // proof registration does: a verified address whose owner has shown they hold it, not one only claimed by a link.
  const { email, proven } = await getIdentityProof(identity);
  if (!email || !proven) return null;
  const [linked] = await db
    .update(users)
    .set({ identityId: identity.id })
    .where(and(eq(users.email, email), isNull(users.identityId)))
    .returning();
  return linked ? activateLegacyPending(db, linked) : null;
});

export function isStaff(user: Pick<User, "role">) {
  return isStaffRole(user.role);
}
export function isAdministrator(user: Pick<User, "role">) {
  return user.role === "founder";
}

/**
 * Any signed-in member row, including pending verification. Redirects otherwise. Access ends on the very next request
 * for suspended, banned and deleted members, and for a member who asked to delete the account (they can only cancel).
 */
export async function requireMember(): Promise<User> {
  const viewer = await getViewer();
  if (!viewer) {
    const identity = await getIdentity();
    redirect(identity ? "/onboarding" : "/sign-in");
  }
  if (viewer.status === "suspended" || viewer.status === "banned") redirect("/suspended");
  if (viewer.deletionRequestedAt) redirect("/account/deletion");
  return viewer;
}

/** A fully active (verified) member. Use for every (app) page and every mutation. */
export async function requireActiveMember(): Promise<User> {
  const viewer = await requireMember();
  if (viewer.status !== "active" || !viewer.onboardedAt) redirect("/onboarding");
  return viewer;
}

export async function requireStaff(): Promise<User> {
  const viewer = await requireActiveMember();
  if (!isStaff(viewer)) redirect("/home");
  return viewer;
}

export async function requireAdministrator(): Promise<User> {
  const viewer = await requireActiveMember();
  if (!isAdministrator(viewer)) redirect("/home");
  return viewer;
}
