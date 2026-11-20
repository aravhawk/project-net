import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { blocks, entries, follows, mutes, uploads, users, verifications, type Link as MemberLink } from "@/lib/db/schema";
import { toMemberRef } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import { renderBio } from "@/lib/markdown";
import { getFollowCounts } from "@/lib/social/follows";
import { listSharedCollectionsByHandle, type CollectionSummary } from "@/lib/collections/service";
import type { Role } from "@/lib/roles";

export type ProfileBadge = {
  provider: "github" | "orcid" | "domain";
  label: string;
  href: string | null;
};

export type Profile = {
  ref: MemberRef;
  role: Role;
  /** Status is active. Staff can open other profiles, but a member who is not active shares no collections. */
  active: boolean;
  bio: string | null;
  /** The bio rendered as sanitized markdown-lite HTML. Empty when there is no bio. */
  bioHtml: string;
  location: string | null;
  pronouns: string | null;
  links: MemberLink[];
  joinedAt: Date;
  working: { id: string; title: string } | null;
  badges: ProfileBadge[];
  isSelf: boolean;
  viewerFollows: boolean;
  viewerBlocked: boolean;
  viewerMuted: boolean;
  /** Tokens built with the agents, or null when there are none or the member hid the number. The owner always sees theirs. */
  lifetimeTokens: number | null;
  hideLifetimeTokens: boolean;
  /** Private: only populated for the profile owner. */
  counts: { followers: number; following: number } | null;
};

/** Only http(s) URLs are ever rendered as links. */
export function safeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function badgeFor(v: { provider: "github" | "orcid" | "domain"; handle: string | null; externalId: string; profileUrl: string | null }): ProfileBadge {
  if (v.provider === "github") {
    const login = v.handle ?? v.externalId;
    return { provider: "github", label: login, href: safeUrl(v.profileUrl) ?? `https://github.com/${encodeURIComponent(login)}` };
  }
  if (v.provider === "orcid") {
    const id = v.handle ?? v.externalId;
    return { provider: "orcid", label: id, href: `https://orcid.org/${encodeURIComponent(id)}` };
  }
  const domain = v.handle ?? v.externalId;
  return { provider: "domain", label: domain, href: safeUrl(`https://${domain}`) };
}

/**
 * Load a profile for a viewer. Returns null (rendered as not found) when the member does not exist, is not
 * active (staff may still look), or has blocked the viewer.
 */
export async function getProfile(
  db: DbOrTx,
  handle: string,
  viewer: { id: string; staff: boolean },
): Promise<Profile | null> {
  // The member, their display ref and the viewer's relationship to them (blocked by, blocked, following, muted) in one
  // round trip, so the not-found and blocked cases are decided before anything else is read.
  const avatar = alias(uploads, "avatar_upload");
  const [row] = await db
    .select({
      u: users,
      avatarStatus: avatar.status,
      verified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
      blockedBy: sql<boolean>`exists (select 1 from ${blocks} b where b.user_id = ${users.id} and b.blocked_id = ${viewer.id})`,
      blocked: sql<boolean>`exists (select 1 from ${blocks} b where b.user_id = ${viewer.id} and b.blocked_id = ${users.id})`,
      follows: sql<boolean>`exists (select 1 from ${follows} f where f.follower_id = ${viewer.id} and f.followee_id = ${users.id})`,
      muted: sql<boolean>`exists (select 1 from ${mutes} m where m.user_id = ${viewer.id} and m.target_type = 'user' and m.target = ${users.id}::text)`,
    })
    .from(users)
    .leftJoin(avatar, eq(avatar.id, users.avatarUploadId))
    .where(eq(users.handle, handle.toLowerCase()))
    .limit(1);
  if (!row) return null;
  const { u } = row;
  const isSelf = u.id === viewer.id;
  if (!isSelf && (u.status !== "active" || u.deletionRequestedAt) && !viewer.staff) return null;
  if (!isSelf && row.blockedBy) return null;

  const ref = toMemberRef({ ...u, avatarStatus: row.avatarStatus, verified: row.verified });
  const [vs, working, counts, bioHtml] = await Promise.all([
    db
      .select({
        provider: verifications.provider,
        handle: verifications.handle,
        externalId: verifications.externalId,
        profileUrl: verifications.profileUrl,
      })
      .from(verifications)
      .where(eq(verifications.userId, u.id))
      .orderBy(asc(verifications.verifiedAt)),
    u.currentProjectId
      ? db
          .select({ id: entries.id, title: entries.title })
          .from(entries)
          .where(
            and(
              eq(entries.id, u.currentProjectId),
              eq(entries.authorId, u.id),
              sql`${entries.deletedAt} is null`,
              sql`${entries.hiddenAt} is null`,
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    isSelf ? getFollowCounts(db, u.id) : Promise.resolve(null),
    renderBio(u.bio),
  ]);
  const viewerFollows = !isSelf && Boolean(row.follows);
  const viewerBlocked = !isSelf && Boolean(row.blocked);
  const viewerMuted = !isSelf && Boolean(row.muted);

  const order = { github: 0, orcid: 1, domain: 2 } as const;
  const badges = vs.map(badgeFor).sort((a, b) => order[a.provider] - order[b.provider]);
  const w = working[0];
  return {
    ref,
    role: u.role,
    active: u.status === "active",
    bio: u.bio,
    bioHtml,
    location: u.location,
    pronouns: u.pronouns,
    links: (u.links ?? []).filter((l) => safeUrl(l.url)),
    joinedAt: u.activatedAt ?? u.createdAt,
    working: w?.title ? { id: w.id, title: w.title } : null,
    badges,
    isSelf,
    viewerFollows,
    viewerBlocked,
    viewerMuted,
    lifetimeTokens: u.lifetimeTokens > 0 && (isSelf || !u.hideLifetimeTokens) ? u.lifetimeTokens : null,
    hideLifetimeTokens: u.hideLifetimeTokens,
    counts,
  };
}


/**
 * A profile and the collections it shows, read side by side instead of one after the other. The collections follow
 * listMemberCollections' rule: the owner sees their own; anyone else only those of an active member in no block
 * relationship with them (a member who blocked the viewer already makes the profile null).
 */
export async function getProfileWithCollections(
  db: DbOrTx,
  handle: string,
  viewer: { id: string; staff: boolean },
): Promise<{ profile: Profile; collections: CollectionSummary[] } | null> {
  const [profile, shared] = await Promise.all([getProfile(db, handle, viewer), listSharedCollectionsByHandle(db, handle)]);
  if (!profile) return null;
  const visible = profile.isSelf || (profile.active && !profile.viewerBlocked);
  // The id check keeps a handle that changed between the two reads from lending one member's collections to another.
  return { profile, collections: visible ? shared.filter((c) => c.ownerId === profile.ref.id) : [] };
}
