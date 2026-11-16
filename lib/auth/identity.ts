import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cache } from "react";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { clerkEnabled, devAuthEnabled, getSessionSecret } from "@/lib/env";

/**
 * Identity = "who is authenticated" (Clerk user, or a dev cookie identity).
 * Membership (our users row, status, role) is resolved separately in ./viewer.ts.
 */
export type Identity = { id: string; email: string | null };

const DEV_COOKIE = "pn_dev_identity";

function sign(value: string) {
  return createHmac("sha256", getSessionSecret()).update(value).digest("base64url");
}

export async function getIdentity(): Promise<Identity | null> {
  // Identity is per-request: never let a page that depends on it be prerendered.
  await connection();
  if (clerkEnabled) {
    const { auth } = await import("@clerk/nextjs/server");
    const { userId } = await auth();
    return userId ? { id: userId, email: null } : null;
  }
  if (!devAuthEnabled) return null;
  const raw = (await cookies()).get(DEV_COOKIE)?.value;
  if (!raw) return null;
  const [payload, mac] = raw.split(".");
  if (!payload || !mac) return null;
  const expected = sign(payload);
  if (expected.length !== mac.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) return null;
  const email = Buffer.from(payload, "base64url").toString("utf8");
  return { id: `dev:${email}`, email };
}

/**
 * The Clerk user behind an identity, fetched once per request: a new member's onboarding page needs it for the
 * viewer lookup, the email and the invitation code, and each is otherwise its own HTTP call to Clerk. Null when the
 * user is gone: a session can outlive its Clerk user for up to a minute (the account was deleted), and that is "no
 * user", not a crash. Outside a render (actions) React's `cache` does not memoize, so each call fetches.
 */
const getClerkUser = cache(async (id: string) => {
  const { clerkClient } = await import("@clerk/nextjs/server");
  try {
    return await (await clerkClient()).users.getUser(id);
  } catch (err) {
    if ((err as { status?: number })?.status === 404) return null;
    throw err;
  }
});

type ProofUser = {
  publicMetadata?: Record<string, unknown> | null;
  externalAccounts?: { provider: string; emailAddress?: string | null; verification?: { status?: string | null } | null }[];
};

/**
 * Whether the primary email was proven by its owner. A sign-up link that went to the inbox proves it. A "Continue with
 * Google" invitation (public metadata `joinVia: "google"`) hands the link to the visitor's browser instead, so there
 * the proof is a verified Google account with exactly that address. Without it the address is only claimed.
 */
export function emailProven(user: ProofUser, primaryEmail: string): boolean {
  if (user.publicMetadata?.joinVia !== "google") return true;
  const want = primaryEmail.trim().toLowerCase();
  return (user.externalAccounts ?? []).some(
    (a) => a.provider.includes("google") && a.verification?.status === "verified" && a.emailAddress?.trim().toLowerCase() === want,
  );
}

/** An active Clerk session of the identity: its id and when it started (epoch milliseconds). */
export type SessionInfo = { id: string; createdAt: number };

/**
 * Which session may register a "Continue with Google" account, and which sessions to end first. The invitation link
 * goes to the browser, and when Clerk can complete the account on the link alone, whoever opened it holds a session
 * before anyone has proven the address. The rightful owner always signs in later (the link works once, and signing in
 * again needs the inbox or the Google account), so only the newest active session may register, and every other
 * session is ended. An older session, or one Clerk no longer lists, may not.
 */
export function googleJoinSessionClaim(currentId: string | null, sessions: SessionInfo[]): { ok: boolean; revoke: string[] } {
  const current = sessions.find((s) => s.id === currentId);
  if (!current) return { ok: false, revoke: [] };
  const others = sessions.filter((s) => s.id !== current.id);
  if (others.some((s) => s.createdAt >= current.createdAt)) return { ok: false, revoke: [] };
  return { ok: true, revoke: others.map((s) => s.id) };
}

/**
 * Before registering a "Continue with Google" account: true when this session may register (see
 * googleJoinSessionClaim), after ending the identity's other sessions. Always true for every other kind of account.
 */
export async function claimGoogleJoinSession(identity: Identity, meta: Record<string, unknown>): Promise<boolean> {
  if (!clerkEnabled || meta.joinVia !== "google") return true;
  const { auth, clerkClient } = await import("@clerk/nextjs/server");
  const { sessionId } = await auth();
  const clerk = await clerkClient();
  const list = await clerk.sessions.getSessionList({ userId: identity.id, status: "active", limit: 100 });
  const claim = googleJoinSessionClaim(
    sessionId,
    list.data.map((s) => ({ id: s.id, createdAt: s.createdAt })),
  );
  if (!claim.ok) return false;
  await Promise.all(claim.revoke.map((id) => clerk.sessions.revokeSession(id)));
  return true;
}

/** Verified primary email of the current identity (fetched from Clerk when needed). */
export async function getIdentityEmail(identity: Identity): Promise<string | null> {
  return (await getIdentityProof(identity)).email;
}

/** The verified primary email, and whether its owner has proven it (see `emailProven`). Registration needs both. */
export async function getIdentityProof(identity: Identity): Promise<{ email: string | null; proven: boolean }> {
  if (identity.email) return { email: identity.email.toLowerCase(), proven: true };
  if (!clerkEnabled) return { email: null, proven: false };
  const user = await getClerkUser(identity.id);
  if (!user) return { email: null, proven: false };
  const primary = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId);
  if (!primary || primary.verification?.status !== "verified") return { email: null, proven: false };
  const email = primary.emailAddress.toLowerCase();
  return { email, proven: emailProven(user, email) };
}

/** Clerk public metadata for the identity (invite code is copied here from Clerk invitations). */
export async function getIdentityMetadata(identity: Identity): Promise<Record<string, unknown>> {
  if (!clerkEnabled) return {};
  const user = await getClerkUser(identity.id);
  return (user?.publicMetadata ?? {}) as Record<string, unknown>;
}

/** Development only: start a cookie identity for an email. */
export async function setDevIdentity(email: string) {
  if (!devAuthEnabled) throw new Error("Development auth is disabled");
  const payload = Buffer.from(email.toLowerCase()).toString("base64url");
  (await cookies()).set(DEV_COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function clearDevIdentity() {
  (await cookies()).delete(DEV_COOKIE);
}
