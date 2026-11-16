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

/** A Clerk session of the identity, in any status: its id, status and when it started (epoch milliseconds). */
export type SessionInfo = { id: string; status: string; createdAt: number };

/**
 * Whether this session may register a "Continue with Google" account now, or the account must be sealed first.
 *
 * The invitation link goes to the browser, and when Clerk can complete the account on the link alone, whoever opened it
 * holds a session before the address is proven, and could add a sign-in method of their own and use it again later. So
 * no session from before the proof is trusted on its own:
 *  - "register" when this is the only session the account has ever had (the person who opened the link is the person
 *    who proved the address with Google), or when this session started after the account was sealed;
 *  - "seal" otherwise: end every session, remove every sign-in method but the address and its Google account, and
 *    record when (sealedAt). After that only the owner, who holds the inbox and the Google account, can sign in again.
 */
export function googleJoinDecision(currentId: string | null, sessions: SessionInfo[], sealedAt: number | null): "register" | "seal" {
  const current = sessions.find((s) => s.id === currentId);
  if (!current) return "seal";
  if (sealedAt !== null && current.createdAt > sealedAt) return "register";
  return sessions.length === 1 ? "register" : "seal";
}

/** What a Clerk user can sign in with, as far as cleaning up a Google join needs to know. */
export type CredentialUser = {
  primaryEmailAddressId: string | null;
  emailAddresses: { id: string; emailAddress: string }[];
  phoneNumbers: { id: string }[];
  externalAccounts: { id: string; provider: string; emailAddress?: string | null; verification?: { status?: string | null } | null }[];
  web3Wallets: unknown[];
  enterpriseAccounts?: unknown[];
  passwordEnabled: boolean;
  twoFactorEnabled: boolean;
};

/**
 * Sign-in methods on a "Continue with Google" account other than the invited address and the Google account that
 * proved it. A session opened from the link before that proof could have added them (a second email, a phone, another
 * social account), and ending the session would not remove them. They are removed before registration; kinds this app
 * never uses and cannot remove (a password, a wallet, enterprise SSO) block registration instead.
 */
export function preProofCredentials(user: CredentialUser): {
  emails: string[];
  phones: string[];
  externalAccounts: string[];
  disableMfa: boolean;
  blocked: boolean;
} {
  const primary = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId);
  const want = primary?.emailAddress.trim().toLowerCase();
  const proof = (a: CredentialUser["externalAccounts"][number]) =>
    a.provider.includes("google") && a.verification?.status === "verified" && a.emailAddress?.trim().toLowerCase() === want;
  return {
    emails: user.emailAddresses.filter((e) => e.id !== user.primaryEmailAddressId).map((e) => e.id),
    phones: user.phoneNumbers.map((p) => p.id),
    externalAccounts: user.externalAccounts.filter((a) => !proof(a)).map((a) => a.id),
    disableMfa: user.twoFactorEnabled,
    blocked: !primary || user.passwordEnabled || user.web3Wallets.length > 0 || (user.enterpriseAccounts?.length ?? 0) > 0,
  };
}

export type GoogleJoinClaim = "ok" | "reauthenticate" | "unexpected_credentials";

const SEALED_AT = "googleJoinSealedAt";

/**
 * Before registering a "Continue with Google" account (see googleJoinDecision). Returns "ok" when this session may
 * register, after ending the identity's other sessions and removing every other sign-in method; "reauthenticate" when
 * the account was sealed and the owner must sign in again; "unexpected_credentials" when it holds a sign-in method this
 * app cannot remove. Always "ok" for every other kind of account.
 */
export async function claimGoogleJoinSession(identity: Identity, meta: Record<string, unknown>): Promise<GoogleJoinClaim> {
  if (!clerkEnabled || meta.joinVia !== "google") return "ok";
  const { auth, clerkClient } = await import("@clerk/nextjs/server");
  const { sessionId } = await auth();
  const clerk = await clerkClient();
  const userId = identity.id;

  const activeSessions = async () => (await clerk.sessions.getSessionList({ userId, status: "active", limit: 100 })).data;
  const revokeAll = async (keep: string | null) =>
    Promise.all((await activeSessions()).filter((s) => s.id !== keep).map((s) => clerk.sessions.revokeSession(s.id)));
  /** Removes every sign-in method but the address and its Google account. False when one cannot be removed. */
  const strip = async () => {
    const extra = preProofCredentials(await clerk.users.getUser(userId));
    if (extra.blocked) return false;
    await Promise.all([
      ...extra.emails.map((id) => clerk.emailAddresses.deleteEmailAddress(id)),
      ...extra.phones.map((id) => clerk.phoneNumbers.deletePhoneNumber(id)),
      ...extra.externalAccounts.map((externalAccountId) => clerk.users.deleteUserExternalAccount({ userId, externalAccountId })),
    ]);
    if (extra.disableMfa) await clerk.users.disableUserMFA(userId);
    return true;
  };
  const seal = async (): Promise<GoogleJoinClaim> => {
    // Sessions first, so nobody can add a sign-in method while the others are removed.
    await revokeAll(null);
    const clean = await strip();
    await clerk.users.updateUserMetadata(userId, { privateMetadata: { [SEALED_AT]: Date.now() } });
    return clean ? "reauthenticate" : "unexpected_credentials";
  };

  const user = await clerk.users.getUser(userId);
  const sealed = user.privateMetadata?.[SEALED_AT];
  const all = (await clerk.sessions.getSessionList({ userId, limit: 100 })).data;
  const decision = googleJoinDecision(
    sessionId,
    all.map((s) => ({ id: s.id, status: s.status, createdAt: s.createdAt })),
    typeof sealed === "number" ? sealed : null,
  );
  if (decision === "seal") return seal();

  await revokeAll(sessionId);
  if (!(await strip())) return "unexpected_credentials";
  // Nothing else may remain: if a sign-in method or another session appeared meanwhile, seal instead.
  const after = preProofCredentials(await clerk.users.getUser(userId));
  const others = (await activeSessions()).filter((s) => s.id !== sessionId);
  if (after.emails.length || after.phones.length || after.externalAccounts.length || others.length) return seal();
  return "ok";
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
