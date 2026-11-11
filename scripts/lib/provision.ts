import { and, eq, or } from "drizzle-orm";
import type { Db } from "../../lib/db/core";
import { auditLog, spaceMembers, spaces, users, type User } from "../../lib/db/schema";

/** Launch spaces (SPEC §16). Re-running never overwrites edits a founder made later. */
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

export type FounderSpec = { email: string; name: string; handle: string };

const HANDLE = /^[a-z0-9_]{3,24}$/;

function deriveHandle(name: string): string {
  const folded = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  return folded.slice(0, 24);
}

/** FOUNDER_1_* and FOUNDER_2_* from the environment. Both are optional individually, at least one is required. */
export function readFounderSpecs(env: NodeJS.ProcessEnv): FounderSpec[] {
  const specs: FounderSpec[] = [];
  for (const n of [1, 2]) {
    const email = env[`FOUNDER_${n}_EMAIL`]?.trim().toLowerCase();
    const name = env[`FOUNDER_${n}_NAME`]?.trim();
    if (!email && !name) continue;
    if (!email || !name) throw new Error(`FOUNDER_${n}_EMAIL and FOUNDER_${n}_NAME must both be set.`);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`FOUNDER_${n}_EMAIL is not a valid email address.`);
    const handle = (env[`FOUNDER_${n}_HANDLE`]?.trim().toLowerCase() || deriveHandle(name)).replace(/^@/, "");
    if (!HANDLE.test(handle)) {
      throw new Error(`Founder ${n} handle "${handle}" must be 3 to 24 lowercase letters, numbers or underscores. Set FOUNDER_${n}_HANDLE.`);
    }
    specs.push({ email, name, handle });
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
export async function findOrCreateClerkUser(secret: string, spec: FounderSpec): Promise<string> {
  const found = await clerk<{ id: string }[]>(secret, `/users?email_address=${encodeURIComponent(spec.email)}&limit=1`);
  if (found[0]?.id) return found[0].id;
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
 * Create or update a founder: role founder, active, onboarded, name approved. Safe to run again.
 * Pass `identityId` null to provision the row before an identity exists (the Clerk user.created webhook finds such a
 * row by email and leaves the new Clerk user alone; the identity is linked on first sign-in or by a second call).
 */
export async function upsertFounder(db: Db, spec: FounderSpec, identityId: string | null): Promise<{ user: User; created: boolean }> {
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
    const [user] = await db
      .update(users)
      .set({
        ...common,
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

  const [user] = await db.insert(users).values({ ...common, email: spec.email, handle: spec.handle, identityId }).returning();
  await db.insert(auditLog).values({ actorId: null, action: "founder.create", targetType: "user", targetId: user.id, meta: {} });
  return { user, created: true };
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
