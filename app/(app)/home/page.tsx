import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { CompassIcon, SquaresFourIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getSlotSummary } from "@/lib/invites/slots";
import { buildHref, parseKind, parseStatus, pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadFeedPage, type FeedScope } from "@/lib/feed/scope";
import { recentMembers } from "@/lib/feed/queries";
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
          body={scope.feed === "discover" ? "Nothing of this kind in the last 21 days." : "Nothing of this kind from your follows yet."}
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
          title="Nothing here yet"
          body="Discover ranks the last 21 days of work."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/new">Post the first entry</Link>
            </Button>
          }
        />
      );
    }
    // An empty Following feed is never a dead end: show what is active across the network instead.
    const active = await loadFeedPage(db, feedViewer(viewer), { feed: "discover" });
    if (active.cards.length === 0) {
      return (
        <EmptyState
          icon={<SquaresFourIcon />}
          title="Quiet for now"
          body="Join a space or follow a few members and their work lands here."
          action={
            <Button asChild size="sm">
              <Link href="/spaces">Browse spaces</Link>
            </Button>
          }
        />
      );
    }
    return (
      <>
        <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pb-4 text-[15px] text-ink-2 sm:px-6">
          <span>Nothing from your follows yet. Here’s what’s active.</span>
          <Link href="/spaces" className="text-signal underline-offset-4 hover:underline">
            Join a space
          </Link>
        </p>
        <EntryList cards={active.cards.slice(0, 10)} />
        <div className="pb-6" />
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

      {/* The rail carries the meter from lg up; below that it lives here. */}
      <SlotMeter slots={slots} className="lg:hidden" />
    </>
  );
}
