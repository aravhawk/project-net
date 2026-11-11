import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { entries, users, verifications, type Link as MemberLink } from "@/lib/db/schema";
import { loadMemberRef } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import { renderBio } from "@/lib/markdown";
import { hasBlocked, isBlockedBy } from "@/lib/social/blocks";
import { hasMutedMember } from "@/lib/social/mutes";
import { getFollowCounts, isFollowing } from "@/lib/social/follows";

export type ProfileBadge = {
  provider: "github" | "orcid" | "domain";
  label: string;
  href: string | null;
};

export type Profile = {
  ref: MemberRef;
  role: "member" | "moderator" | "founder";
  bio: string | null;
  /** The bio rendered as sanitized markdown-lite HTML. Empty when there is no bio. */
  bioHtml: string;
  location: string | null;
  pronouns: string | null;
  links: MemberLink[];
  joinedAt: Date;
  invitedBy: MemberRef | null;
  working: { id: string; title: string } | null;
  badges: ProfileBadge[];
  isSelf: boolean;
  viewerFollows: boolean;
  viewerBlocked: boolean;
  viewerMuted: boolean;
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
  const [u] = await db
    .select()
    .from(users)
    .where(eq(users.handle, handle.toLowerCase()))
    .limit(1);
  if (!u) return null;
  const isSelf = u.id === viewer.id;
  if (!isSelf && (u.status !== "active" || u.deletionRequestedAt) && !viewer.staff) return null;
  if (!isSelf && (await isBlockedBy(db, viewer.id, u.id))) return null;

  const [ref, vs, inviter, working, viewerFollows, viewerBlocked, viewerMuted, counts, bioHtml] = await Promise.all([
    loadMemberRef(db, u.id),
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
    u.invitedById ? loadMemberRef(db, u.invitedById) : Promise.resolve(null),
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
    isSelf ? Promise.resolve(false) : isFollowing(db, viewer.id, u.id),
    isSelf ? Promise.resolve(false) : hasBlocked(db, viewer.id, u.id),
    isSelf ? Promise.resolve(false) : hasMutedMember(db, viewer.id, u.id),
    isSelf ? getFollowCounts(db, u.id) : Promise.resolve(null),
    renderBio(u.bio),
  ]);
  if (!ref) return null;

  const order = { github: 0, orcid: 1, domain: 2 } as const;
  const badges = vs.map(badgeFor).sort((a, b) => order[a.provider] - order[b.provider]);
  const w = working[0];
  return {
    ref,
    role: u.role,
    bio: u.bio,
    bioHtml,
    location: u.location,
    pronouns: u.pronouns,
    links: (u.links ?? []).filter((l) => safeUrl(l.url)),
    joinedAt: u.activatedAt ?? u.createdAt,
    invitedBy: inviter,
    working: w?.title ? { id: w.id, title: w.title } : null,
    badges,
    isSelf,
    viewerFollows,
    viewerBlocked,
    viewerMuted,
    counts,
  };
}

