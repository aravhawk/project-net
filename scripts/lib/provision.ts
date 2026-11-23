import { and, eq, or, sql } from "drizzle-orm";
import type { Db } from "../../lib/db/core";
import { auditLog, spaceMembers, spaces, users, type User } from "../../lib/db/schema";

/** Launch spaces. Re-running never overwrites edits an administrator made later. */
export const LAUNCH_SPACES = [
  {
    slug: "software-systems",
    name: "Software & Systems",
    description: "Operating systems, compilers, databases, networks and the infrastructure that runs them.",
  },
  {
    slug: "ai-ml",
    name: "AI & Machine Learning",
    description: "Models, training and inference, datasets, evaluation and applied machine learning.",
  },
  {
    slug: "hardware-robotics",
    name: "Hardware & Robotics",
    description: "Electronics, embedded systems, fabrication, robots and the mechanics around them.",
  },
  {
    slug: "science-research",
    name: "Science & Research",
    description: "Findings, methods and preprints across the natural and computational sciences.",
  },
] as const;

/** `memberNo` is the administrator's fixed member number: administrators are numbered from 0000 in the order they are listed. */
export type AdministratorSpec = { email: string; name: string; handle: string; memberNo: number };

export const MAX_ADMINISTRATORS = 3;

const HANDLE = /^[a-z0-9_]{3,24}$/;

function deriveHandle(name: string): string {
  const folded = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  return folded.slice(0, 24);
}

/** FOUNDER_1_* to FOUNDER_3_* from the environment. Each is optional, at least one is required. Administrator n is member n - 1. */
export function readAdministratorSpecs(env: NodeJS.ProcessEnv): AdministratorSpec[] {
  const specs: AdministratorSpec[] = [];
  for (let n = 1; n <= MAX_ADMINISTRATORS; n++) {
    const email = env[`FOUNDER_${n}_EMAIL`]?.trim().toLowerCase();
    const name = env[`FOUNDER_${n}_NAME`]?.trim();
    if (!email && !name) continue;
    if (!email || !name) throw new Error(`FOUNDER_${n}_EMAIL and FOUNDER_${n}_NAME must both be set.`);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`FOUNDER_${n}_EMAIL is not a valid email address.`);
    const handle = (env[`FOUNDER_${n}_HANDLE`]?.trim().toLowerCase() || deriveHandle(name)).replace(/^@/, "");
    if (!HANDLE.test(handle)) {
      throw new Error(`Administrator ${n} handle "${handle}" must be 3 to 24 lowercase letters, numbers or underscores. Set FOUNDER_${n}_HANDLE.`);
    }
    specs.push({ email, name, handle, memberNo: n - 1 });
  }
  return specs;
}

// ---------------------------------------------------------------- Clerk (Backend API over fetch, no extra dependency)
async function clerk<T>(secret: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`https://api.clerk.com/v1${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`Clerk API ${init?.method ?? "GET"} ${path} failed (${res.status}): ${await res.text()}`);
  return (await res.json()) as T;
}

/** Find the Clerk user for an email, or create one (the email is marked verified, no password). Returns the Clerk user id. */
export async function findOrCreateClerkUser(secret: string, spec: AdministratorSpec): Promise<string> {
  const found = await clerk<{ id: string; email_addresses?: { email_address: string; verification?: { status?: string } | null }[] }[]>(
    secret,
    `/users?email_address=${encodeURIComponent(spec.email)}&limit=1`,
  );
  if (found[0]?.id) {
    // An address someone merely typed into a Clerk account is not proof it is theirs: the administrator role goes only to a user whose address Clerk has verified.
    const mine = found[0].email_addresses?.find((e) => e.email_address.trim().toLowerCase() === spec.email);
    if (mine?.verification?.status !== "verified") {
      throw new Error(`The Clerk user for ${spec.email} has not verified that address, so it cannot be made an administrator. Ask them to verify it, or remove that Clerk user.`);
    }
    return found[0].id;
  }
  const [first, ...rest] = spec.name.split(/\s+/);
  const created = await clerk<{ id: string }>(secret, "/users", {
    method: "POST",
    body: JSON.stringify({
      email_address: [spec.email],
      first_name: first,
      last_name: rest.join(" ") || undefined,
      skip_password_requirement: true,
      skip_password_checks: true,
    }),
  });
  return created.id;
}

// ---------------------------------------------------------------- database
/**
 * Create or update an administrator: role founder, active, onboarded, name approved. Safe to run again.
 * Pass `identityId` null to provision the row before an identity exists (the Clerk user.created webhook finds such a
 * row by email and leaves the new Clerk user alone; the identity is linked on first sign-in or by a second call).
 */
export async function upsertAdministrator(db: Db, spec: AdministratorSpec, identityId: string | null): Promise<{ user: User; created: boolean }> {
  const [existing] = await db
    .select()
    .from(users)
    .where(or(eq(users.email, spec.email), eq(users.handle, spec.handle)))
    .limit(1);
  const now = new Date();
  const common = {
    legalName: spec.name,
    nameStatus: "approved" as const,
    role: "founder" as const,
    status: "active" as const,
    activatedAt: now,
    onboardedAt: now,
    cocAcceptedAt: now,
  };

  if (existing) {
    if (existing.email !== spec.email) {
      throw new Error(`The handle @${spec.handle} belongs to ${existing.email}. Choose another with FOUNDER_n_HANDLE.`);
    }
    // Promoting a member who already signed in needs the Clerk identity the caller trusts to be that member's: an email match
    // alone must not hand the role to whichever session holds the row.
    if (existing.role !== "founder" && existing.identityId && existing.identityId !== identityId && !(existing.identityId.startsWith("user_") && identityId?.startsWith("dev:"))) {
      throw new Error(`${spec.email} already belongs to a member who has signed in. Run founders:create with Clerk configured so the verified Clerk identity can be confirmed before the role is granted.`);
    }
    if (existing.memberNo !== spec.memberNo) {
      const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.memberNo, spec.memberNo)).limit(1);
      if (taken) throw new Error(`Member number ${spec.memberNo} is already taken, so ${spec.email} cannot be given it.`);
    }
    const [user] = await db
      .update(users)
      .set({
        ...common,
        memberNo: spec.memberNo,
        activatedAt: existing.activatedAt ?? now,
        onboardedAt: existing.onboardedAt ?? now,
        cocAcceptedAt: existing.cocAcceptedAt ?? now,
        identityId:
          identityId === null || (existing.identityId?.startsWith("user_") && identityId.startsWith("dev:"))
            ? existing.identityId
            : identityId,
      })
      .where(eq(users.id, existing.id))
      .returning();
    await db.insert(auditLog).values({ actorId: null, action: "founder.update", targetType: "user", targetId: user.id, meta: {} });
    return { user, created: false };
  }

  const [user] = await db
    .insert(users)
    .values({ ...common, email: spec.email, handle: spec.handle, identityId, memberNo: spec.memberNo })
    .returning();
  await db.insert(auditLog).values({ actorId: null, action: "founder.create", targetType: "user", targetId: user.id, meta: {} });
  return { user, created: true };
}

/**
 * Administrators take explicit member numbers (0000 up), which the serial sequence knows nothing about. Move it past the
 * highest number in use so the next member to join gets the next free one. Call after creating administrators.
 */
export async function syncMemberNumbers(db: Db) {
  await db.execute(
    sql`select setval(pg_get_serial_sequence('users', 'member_no'), greatest((select coalesce(max(member_no), 0) from users), 1))`,
  );
}

/** Insert the launch spaces that do not exist yet. Returns every launch space row. */
export async function ensureLaunchSpaces(db: Db, createdById: string | null) {
  for (const [position, s] of LAUNCH_SPACES.entries()) {
    await db.insert(spaces).values({ ...s, position, createdById }).onConflictDoNothing({ target: spaces.slug });
  }
  const rows = await db.select().from(spaces);
  return LAUNCH_SPACES.map((s) => rows.find((r) => r.slug === s.slug)!);
}

export async function joinSpaces(db: Db, userId: string, spaceIds: string[]) {
  for (const spaceId of spaceIds) {
    await db.insert(spaceMembers).values({ spaceId, userId }).onConflictDoNothing();
  }
}

export async function isInSpace(db: Db, userId: string, spaceId: string) {
  const [row] = await db
    .select({ id: spaceMembers.userId })
    .from(spaceMembers)
    .where(and(eq(spaceMembers.userId, userId), eq(spaceMembers.spaceId, spaceId)));
  return Boolean(row);
}
