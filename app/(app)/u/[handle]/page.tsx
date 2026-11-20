import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowUpRightIcon,
  GithubLogoIcon,
  GlobeIcon,
  IdentificationCardIcon,
  PencilSimpleIcon,
  ProhibitIcon,
  SealCheckIcon,
  SpeakerSlashIcon,
} from "@phosphor-icons/react/dist/ssr";
import { isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getProfileWithCollections, safeUrl, type Profile, type ProfileBadge } from "@/lib/profile/queries";
import { pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadResolvedFeedPage, type FeedScope } from "@/lib/feed/scope";
import { longDate, memberNo } from "@/lib/format";
import { Page, EmptyState } from "@/components/shell/page";
import { Avatar } from "@/components/member/avatar";
import { VerifiedMark } from "@/components/member/verified-mark";
import { FollowButton } from "@/components/member/follow-button";
import { UnmuteButton } from "@/components/member/mute-controls";
import { Prose } from "@/components/entry/prose";
import { ProfileCollections } from "@/components/collections/profile-collections";
import { ProfileMenu, UnblockButton } from "@/components/member/profile-menu";
import { EntryList } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { UnderlineTabs } from "@/components/feed/tabs";
import { MoreEntries } from "@/components/feed/more-entries";
import { ProjectRow } from "@/components/feed/project-row";
import { FeedSkeleton, FeedSuspense } from "@/components/feed/skeleton";
import type { Role } from "@/lib/roles";

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  return { title: `@${handle}` };
}

type ProfileScope = Extract<FeedScope, { feed: "profile" }>;

const TABS = ["projects", "research", "all"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { projects: "Projects", research: "Research", all: "All activity" };

const BADGE_ICON = { github: GithubLogoIcon, orcid: IdentificationCardIcon, domain: GlobeIcon } as const;
const BADGE_NAME = { github: "GitHub", orcid: "ORCID iD", domain: "Domain" } as const;

export default async function ProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: SearchParams;
}) {
  const viewer = await requireActiveMember();
  const [{ handle }, sp] = await Promise.all([params, searchParams]);
  const db = await getDb();
  // Collections sit above the tabs, so they must be known before the first paint: streaming them in later pushed
  // the tabs and the feed down by a whole section. They are read alongside the profile, not after it.
  const loaded = await getProfileWithCollections(db, handle, { id: viewer.id, staff: isStaff(viewer) });
  if (!loaded) notFound();
  const { profile, collections } = loaded;

  const tabParam = pick(sp.tab);
  const tab: Tab = (TABS as readonly string[]).includes(tabParam ?? "") ? (tabParam as Tab) : "projects";
  const scope: ProfileScope = {
    feed: "profile",
    handle: profile.ref.handle,
    kind: tab === "projects" ? "project" : tab === "research" ? "research" : undefined,
  };

  return (
    <Page>
      <ProfileHeader profile={profile} />
      {profile.viewerMuted && !profile.viewerBlocked ? (
        <div className="mx-4 mb-4 flex flex-wrap items-center justify-between gap-3 border-y border-rule py-4 sm:mx-6">
          <p className="inline-flex max-w-[56ch] items-start gap-2 text-[15px] leading-relaxed text-ink-2">
            <SpeakerSlashIcon className="mt-1 size-4 shrink-0 text-ink-3" aria-hidden />
            <span>
              You muted {profile.ref.legalName}. Their work stays out of your feeds and notifications, but this page still shows it.
            </span>
          </p>
          <UnmuteButton targetId={profile.ref.id} name={profile.ref.legalName} />
        </div>
      ) : null}
      {!profile.viewerBlocked ? <ProfileCollections collections={collections} isSelf={profile.isSelf} /> : null}
      {profile.viewerBlocked ? (
        <div className="mx-4 mt-2 flex flex-wrap items-center justify-between gap-3 border-y border-rule py-4 sm:mx-6">
          <p className="inline-flex items-center gap-2 text-[15px] text-ink-2">
            <ProhibitIcon className="size-4 text-ink-3" aria-hidden /> You blocked {profile.ref.legalName}. Their work is hidden from you.
          </p>
          <UnblockButton targetId={profile.ref.id} name={profile.ref.legalName} />
        </div>
      ) : (
        <>
          <div className="px-4 sm:px-6">
            <UnderlineTabs
              label="Profile sections"
              items={TABS.map((t) => ({ href: t === "projects" ? `/u/${profile.ref.handle}` : `/u/${profile.ref.handle}?tab=${t}`, label: TAB_LABEL[t], active: tab === t }))}
            />
          </div>
          <div className="mt-5">
            <FeedSuspense key={tab} fallback={<FeedSkeleton rows={3} />}>
              <ProfileFeed viewer={{ id: viewer.id, role: viewer.role }} scope={scope} tab={tab} profile={profile} />
            </FeedSuspense>
          </div>
        </>
      )}
    </Page>
  );
}

function ProfileHeader({ profile }: { profile: Profile }) {
  const { ref } = profile;
  const details: { label: string; value: React.ReactNode }[] = [];
  details.push({ label: "Joined", value: longDate(profile.joinedAt) });
  if (profile.location) details.push({ label: "Location", value: profile.location });
  if (profile.pronouns) details.push({ label: "Pronouns", value: profile.pronouns });
  if (profile.working) {
    details.push({
      label: "Working on",
      value: (
        <Link href={`/e/${profile.working.id}`} className="type-display text-[1.125rem] text-ink hover:underline">
          {profile.working.title}
        </Link>
      ),
    });
  }
  if (profile.links.length > 0) {
    details.push({
      label: "Links",
      value: (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {profile.links.map((l) => (
            <li key={l.url}>
              <a href={safeUrl(l.url) ?? "#"} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-signal underline underline-offset-2 max-sm:-my-2.5 max-sm:py-2.5">
                {l.label}
                <ArrowUpRightIcon className="size-3" aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      ),
    });
  }

  return (
    <header className="px-4 pt-6 pb-8 sm:px-6 md:pt-10">
      <div className="flex gap-5 sm:gap-7">
        <Avatar name={ref.legalName} src={ref.avatarUrl} size={96} className="size-20 sm:size-24" />
        <div className="grid min-w-0 content-start gap-1.5">
          <p className="type-meta">Member {memberNo(ref.memberNo)}</p>
          <h1 className="type-display text-[2rem] leading-[1.08] text-balance text-ink md:text-[2.5rem]">
            {ref.legalName}
            {ref.verified ? <VerifiedMark display className="ml-2" /> : null}
          </h1>
          <p className="truncate text-[15px] text-ink-3">@{ref.handle}</p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {profile.isSelf ? (
          <Button asChild variant="outline">
            <Link href="/settings">
              <PencilSimpleIcon /> Edit profile
            </Link>
          </Button>
        ) : (
          <>
            {!profile.viewerBlocked ? <FollowButton targetId={ref.id} name={ref.legalName} following={profile.viewerFollows} /> : null}
            <ProfileMenu targetId={ref.id} name={ref.legalName} blocked={profile.viewerBlocked} muted={profile.viewerMuted} />
          </>
        )}
        {profile.counts ? (
          <p className="type-meta ml-1">
            {profile.counts.followers} {profile.counts.followers === 1 ? "follower" : "followers"} · {profile.counts.following} following
          </p>
        ) : null}
      </div>

      {profile.lifetimeTokens !== null ? (
        <p className="type-meta mt-4">
          {profile.lifetimeTokens.toLocaleString("en-US")} tokens built with
          {profile.isSelf && profile.hideLifetimeTokens ? " (only you see this)" : ""}
        </p>
      ) : null}

      {profile.badges.length > 0 ? (
        <ul aria-label="Verifications" className="mt-5 flex flex-wrap gap-2">
          {profile.badges.map((b) => (
            <li key={`${b.provider}:${b.label}`}>
              <VerificationBadge badge={b} />
            </li>
          ))}
        </ul>
      ) : null}

      {profile.bioHtml ? <Prose html={profile.bioHtml} className="mt-5 max-w-[60ch] text-[16px] leading-relaxed" /> : null}

      <dl className="mt-6 divide-y divide-rule border-y border-rule text-[15px]">
        {details.map((d) => (
          <div key={d.label} className="grid gap-x-6 gap-y-0.5 py-2.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-baseline">
            <dt className="type-meta">{d.label}</dt>
            <dd className="min-w-0 text-ink-2">{d.value}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}

function VerificationBadge({ badge }: { badge: ProfileBadge }) {
  const Icon = BADGE_ICON[badge.provider];
  const body = (
    <>
      <Icon className="size-3.5 text-ink-3" aria-hidden />
      <span className="sr-only">{BADGE_NAME[badge.provider]}: </span>
      <span className="font-mono">{badge.label}</span>
      <SealCheckIcon weight="fill" className="size-3.5 text-signal" aria-label="Verified" />
    </>
  );
  const cls = "inline-flex h-7 items-center gap-1.5 rounded-md border border-rule px-2 text-xs text-ink-2 max-sm:h-10";
  return badge.href ? (
    <a href={badge.href} target="_blank" rel="noopener noreferrer nofollow" className={`${cls} transition-colors hover:border-rule-strong hover:bg-paper-2 hover:text-ink`}>
      {body}
    </a>
  ) : (
    <span className={cls}>{body}</span>
  );
}

async function ProfileFeed({
  viewer,
  scope,
  tab,
  profile,
}: {
  viewer: { id: string; role: Role };
  scope: ProfileScope;
  tab: Tab;
  profile: Profile;
}) {
  // The page already resolved the handle; `scope` still goes to MoreEntries for the next pages.
  const page = await loadResolvedFeedPage(await getDb(), feedViewer(viewer), scope, profile.ref.id);
  const name = profile.isSelf ? "You haven’t" : `${profile.ref.legalName} hasn’t`;

  if (page.cards.length === 0) {
    const copy = {
      projects: { title: "No projects yet", body: `${name} shared a project.` },
      research: { title: "No research yet", body: `${name} shared any research.` },
      all: { title: "No activity yet", body: `${name} published anything yet.` },
    }[tab];
    return (
      <EmptyState
        title={copy.title}
        body={copy.body}
        action={
          tab !== "all" ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/u/${profile.ref.handle}?tab=all`}>See all activity</Link>
            </Button>
          ) : profile.isSelf ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/new">New entry</Link>
            </Button>
          ) : undefined
        }
      />
    );
  }

  if (tab === "projects") {
    return (
      <>
        <div className="divide-y divide-rule border-y border-rule">
          {page.cards.map((c) => (
            <ProjectRow key={c.id} card={c} />
          ))}
        </div>
        {page.nextCursor ? <MoreEntries scope={scope} cursor={page.nextCursor} variant="project" /> : <div className="pb-6" />}
      </>
    );
  }
  return (
    <>
      <EntryList cards={page.cards} />
      {page.nextCursor ? <MoreEntries scope={scope} cursor={page.nextCursor} /> : <div className="pb-6" />}
    </>
  );
}
