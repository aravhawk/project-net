import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { CompassIcon, SquaresFourIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getSlotSummary } from "@/lib/invites/slots";
import { buildHref, parseKind, parseStatus, pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadFeedPage, type FeedScope } from "@/lib/feed/scope";
import { getFollowStats, recentMembers } from "@/lib/feed/queries";
import { listJoinedSpaces } from "@/lib/spaces/queries";
import { memberNo } from "@/lib/format";
import { Page, PageHeader, RailSection, EmptyState } from "@/components/shell/page";
import { SlotMeter } from "@/components/shell/slot-meter";
import { Avatar } from "@/components/member/avatar";
import { EntryList } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { UnderlineTabs } from "@/components/feed/tabs";
import { KindFilter } from "@/components/feed/kind-filter";
import { MoreEntries } from "@/components/feed/more-entries";
import { DiscoverNote } from "@/components/feed/discover-note";
import { FeedSkeleton, RailSkeleton } from "@/components/feed/skeleton";

export const metadata: Metadata = { title: "Home" };

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireActiveMember();
  const sp = await searchParams;
  const feed = pick(sp.feed) === "discover" ? "discover" : "following";
  const kind = parseKind(pick(sp.kind));
  const status = kind === "project" ? parseStatus(pick(sp.status)) : undefined;
  const scope: FeedScope = { feed, kind, status };
  const keep = { kind, status };

  return (
    <Page aside={<Suspense fallback={<RailSkeleton />}><HomeRail viewerId={viewer.id} staff={viewer.role !== "member"} /></Suspense>}>
      <PageHeader title="Home" className="pb-3 md:pb-4" />
      <div className="grid gap-3 px-4 sm:px-6">
        <UnderlineTabs
          id="home-tab"
          label="Feed"
          items={[
            { href: buildHref("/home", keep), label: "Following", active: feed === "following" },
            { href: buildHref("/home", { feed: "discover", ...keep }), label: "Discover", active: feed === "discover" },
          ]}
        />
        {feed === "discover" ? <DiscoverNote /> : null}
        <KindFilter path="/home" params={{ feed: feed === "discover" ? "discover" : undefined }} kind={kind} status={status} />
      </div>
      <div className="mt-5">
        <Suspense key={`${feed}|${kind ?? ""}|${status ?? ""}`} fallback={<FeedSkeleton />}>
          <HomeFeed viewer={{ id: viewer.id, role: viewer.role }} scope={scope} />
        </Suspense>
      </div>
    </Page>
  );
}

async function HomeFeed({ viewer, scope }: { viewer: { id: string; role: "member" | "moderator" | "founder" }; scope: FeedScope }) {
  const db = await getDb();
  const page = await loadFeedPage(db, feedViewer(viewer), scope);

  if (page.cards.length === 0) {
    const filtered = Boolean(scope.kind);
    if (filtered) {
      return (
        <EmptyState
          title="Nothing matches this filter"
          body={scope.feed === "discover" ? "Nothing of this type has been active in the last 21 days." : "None of the work you follow is of this type yet."}
          action={
            <Button asChild variant="outline" size="sm">
              <Link href={scope.feed === "discover" ? "/home?feed=discover" : "/home"}>Clear filter</Link>
            </Button>
          }
        />
      );
    }
    if (scope.feed === "discover") {
      return (
        <EmptyState
          icon={<CompassIcon />}
          title="Nothing to rank yet"
          body="Discover looks at the last 21 days. As members publish and comment, the most active work appears here."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/new">Publish an entry</Link>
            </Button>
          }
        />
      );
    }
    const stats = await getFollowStats(db, viewer.id);
    const nothing = stats.following === 0 && stats.spaces === 0 && stats.watches === 0 && stats.tags === 0;
    return (
      <EmptyState
        icon={<SquaresFourIcon />}
        title={nothing ? "Your feed starts with a space" : "Quiet for now"}
        body={
          nothing
            ? "Following shows work from members you follow, spaces you have joined, tags you follow, and projects you watch. Join a space to fill it, or look through Discover to find people worth following."
            : "Nothing new from the members, spaces, tags, and projects you follow. Discover shows what is active across the network."
        }
        action={
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <Link href="/spaces">Browse spaces</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/home?feed=discover">Open Discover</Link>
            </Button>
          </div>
        }
      />
    );
  }

  return (
    <>
      <EntryList cards={page.cards} />
      {page.nextCursor ? <MoreEntries scope={scope} cursor={page.nextCursor} /> : <div className="pb-6" />}
    </>
  );
}

async function HomeRail({ viewerId, staff }: { viewerId: string; staff: boolean }) {
  const db = await getDb();
  const [spaces, recent, slots] = await Promise.all([
    listJoinedSpaces(db, viewerId),
    recentMembers(db, { id: viewerId, staff }, 5),
    getSlotSummary(db, viewerId),
  ]);
  return (
    <>
      <RailSection
        title="Your spaces"
        action={
          <Link href="/spaces" className="text-[13px] text-ink-3 hover:text-ink hover:underline">
            All spaces
          </Link>
        }
      >
        {spaces.length === 0 ? (
          <p className="text-[13px] leading-relaxed text-ink-2">
            You haven’t joined a space.{" "}
            <Link href="/spaces" className="text-signal underline underline-offset-2">
              Find one
            </Link>
            .
          </p>
        ) : (
          <ul className="divide-y divide-rule border-y border-rule">
            {spaces.map((s) => (
              <li key={s.id}>
                <Link href={`/s/${s.slug}`} className="flex h-10 items-center text-[15px] text-ink hover:text-signal">
                  <span className="type-display text-[1.0625rem]">{s.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </RailSection>

      {recent.length > 0 ? (
        <RailSection title="Joined recently">
          <ul className="grid gap-3">
            {recent.map((m) => (
              <li key={m.id}>
                <Link href={`/u/${m.handle}`} className="group flex items-center gap-3">
                  <Avatar name={m.legalName} src={m.avatarUrl} size={32} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink group-hover:underline">{m.legalName}</span>
                    <span className="block truncate font-mono text-xs text-ink-3">
                      @{m.handle} · {memberNo(m.memberNo)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </RailSection>
      ) : null}

      <RailSection
        title="Your invitations"
        action={
          <Link href="/invites" className="text-[13px] text-ink-3 hover:text-ink hover:underline">
            Manage
          </Link>
        }
      >
        {/* The labelled rail already carries the meter from lg up. */}
        <SlotMeter slots={slots} className="lg:hidden" />
        <p className="text-[13px] leading-relaxed text-ink-2">
          {slots.redeemed} joined, {slots.pending} waiting to be used, {slots.available} left to send.
        </p>
      </RailSection>
    </>
  );
}
