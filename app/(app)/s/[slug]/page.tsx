import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { cache } from "react";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getSpaceBySlug, listStewardsBySlug } from "@/lib/spaces/queries";
import { parseKind, parseStatus, pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadResolvedFeedPage, type FeedScope } from "@/lib/feed/scope";
import { Page, EmptyState } from "@/components/shell/page";
import { Avatar } from "@/components/member/avatar";
import { MemberName } from "@/components/member/member-name";
import { EntryList } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { JoinButton } from "@/components/spaces/join-button";
import { KindFilter } from "@/components/feed/kind-filter";
import { MoreEntries } from "@/components/feed/more-entries";
import { FeedSkeleton, FeedSuspense } from "@/components/feed/skeleton";
import type { Role } from "@/lib/roles";

type SpaceScope = Extract<FeedScope, { feed: "space" }>;

// Shared by the metadata and the page, so the space is read once per request.
const loadSpace = cache(async (slug: string) => {
  const viewer = await requireActiveMember();
  return getSpaceBySlug(await getDb(), slug, viewer.id);
});

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const space = await loadSpace(slug);
  return { title: space?.name ?? "Space" };
}

export default async function SpacePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: SearchParams;
}) {
  const viewer = await requireActiveMember();
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const db = await getDb();
  // The stewards are read by slug alongside the space; for a slug with no space they are an empty list, never shown.
  const [space, stewards] = await Promise.all([loadSpace(slug), listStewardsBySlug(db, slug)]);
  if (!space) notFound();
  const kind = parseKind(pick(sp.kind));
  const status = kind === "project" ? parseStatus(pick(sp.status)) : undefined;
  const scope: SpaceScope = { feed: "space", slug: space.slug, kind, status };

  return (
    <Page>
      <header className="grid gap-5 px-4 pt-6 pb-6 sm:px-6 md:pt-10">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <p className="type-meta">Space</p>
            <h1 className="type-display mt-1 text-[2.25rem] leading-[1.08] text-ink md:text-[2.75rem]">{space.name}</h1>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-1">
            <JoinButton spaceId={space.id} name={space.name} joined={Boolean(space.role)} size="default" />
            <Button asChild variant="signal">
              <Link href={`/new?space=${encodeURIComponent(space.slug)}`}>
                <PlusIcon /> New entry in this space
              </Link>
            </Button>
          </div>
        </div>
        {space.description ? <p className="max-w-[60ch] text-[16px] leading-relaxed text-ink-2">{space.description}</p> : null}
        <p className="type-meta">
          {space.memberCount.toLocaleString("en")} {space.memberCount === 1 ? "member" : "members"} · {space.entriesThisWeek.toLocaleString("en")} new this week
        </p>
        {stewards.length > 0 ? (
          <div className="grid gap-2 border-t border-rule pt-4">
            <h2 className="text-sm font-semibold text-ink">{stewards.length === 1 ? "Steward" : "Stewards"}</h2>
            <ul className="flex flex-wrap gap-x-6 gap-y-2">
              {stewards.map((m) => (
                <li key={m.id} className="flex items-center gap-2 text-[13px]">
                  <Avatar name={m.legalName} src={m.avatarUrl} size={24} />
                  <MemberName member={m} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </header>
      <div className="px-4 pb-5 sm:px-6">
        <KindFilter path={`/s/${space.slug}`} kind={kind} status={status} />
      </div>
      <FeedSuspense key={`${kind ?? ""}|${status ?? ""}`} fallback={<FeedSkeleton />}>
        <SpaceFeed viewer={{ id: viewer.id, role: viewer.role }} scope={scope} spaceId={space.id} slug={space.slug} />
      </FeedSuspense>
    </Page>
  );
}

async function SpaceFeed({
  viewer,
  scope,
  spaceId,
  slug,
}: {
  viewer: { id: string; role: Role };
  scope: SpaceScope;
  spaceId: string;
  slug: string;
}) {
  // The page already resolved the slug; `scope` still goes to MoreEntries for the next pages.
  const page = await loadResolvedFeedPage(await getDb(), feedViewer(viewer), scope, spaceId);
  if (page.cards.length === 0) {
    return scope.kind ? (
      <EmptyState
        title="Nothing of this type here"
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={`/s/${slug}`}>Clear filter</Link>
          </Button>
        }
      />
    ) : (
      <EmptyState
        title="No entries yet"
        body="Be the first to publish in this space."
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={`/new?space=${encodeURIComponent(slug)}`}>New entry in this space</Link>
          </Button>
        }
      />
    );
  }
  return (
    <>
      <EntryList cards={page.cards} showSpace={false} />
      {page.nextCursor ? <MoreEntries scope={scope} cursor={page.nextCursor} showSpace={false} /> : <div className="pb-6" />}
    </>
  );
}
