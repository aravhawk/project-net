import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, FolderSimpleIcon, LockSimpleIcon, UsersThreeIcon } from "@phosphor-icons/react/dist/ssr";
import { z } from "zod";
import { cache } from "react";
import { isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getViewableCollection } from "@/lib/collections/service";
import { parseKind, pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadResolvedFeedPage, type FeedScope } from "@/lib/feed/scope";
import { plural } from "@/lib/format";
import { Page, EmptyState } from "@/components/shell/page";
import { EntryList } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { KindFilter } from "@/components/feed/kind-filter";
import { MoreEntries } from "@/components/feed/more-entries";
import { FeedSkeleton, FeedSuspense } from "@/components/feed/skeleton";
import { CollectionManage } from "@/components/collections/collection-manage";
import { VerifiedMark } from "@/components/member/verified-mark";
import type { Role } from "@/lib/roles";

type Props = { params: Promise<{ id: string }>; searchParams: SearchParams };
type CollectionScope = Extract<FeedScope, { feed: "collection" }>;

const load = cache(async (id: string) => {
  const viewer = await requireActiveMember();
  if (!z.uuid().safeParse(id).success) return null;
  const db = await getDb();
  const collection = await getViewableCollection(db, { id: viewer.id, staff: isStaff(viewer) }, id);
  return collection ? { viewer, collection } : null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const loaded = await load(id);
  return { title: loaded?.collection.name ?? "Not found" };
}

export default async function CollectionPage({ params, searchParams }: Props) {
  const { id } = await params;
  const loaded = await load(id);
  if (!loaded) notFound();
  const { viewer, collection: c } = loaded;
  const kind = parseKind(pick((await searchParams).kind));
  const scope: CollectionScope = { feed: "collection", id: c.id, kind };
  const back = c.isOwner ? { href: "/saved", label: "Saved" } : { href: `/u/${c.owner.handle}`, label: c.owner.legalName };

  return (
    <Page>
      <header className="grid gap-4 px-4 pt-6 pb-6 sm:px-6 md:pt-10">
        <Link href={back.href} className="inline-flex w-fit items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink">
          <ArrowLeftIcon aria-hidden className="size-3.5" /> {back.label}
        </Link>
        <div className="grid gap-2">
          <p className="type-meta inline-flex items-center gap-1.5">
            <FolderSimpleIcon aria-hidden className="size-3.5" /> Collection
          </p>
          <h1 className="type-display text-[2rem] leading-[1.1] text-balance text-ink md:text-[2.5rem]">{c.name}</h1>
          {c.description ? <p className="max-w-[60ch] text-[15px] leading-relaxed text-ink-2">{c.description}</p> : null}
        </div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-3">
          <span className="inline-flex items-center gap-1.5">
            {c.visibility === "private" ? <LockSimpleIcon aria-hidden className="size-3.5" /> : <UsersThreeIcon aria-hidden className="size-3.5" />}
            {c.visibility === "private" ? "Only you can see this collection." : c.isOwner ? "Any member can see this collection." : "Shared with members."}
          </span>
          {!c.isOwner ? (
            <span>
              By{" "}
              <Link href={`/u/${c.owner.handle}`} className="inline-flex items-center gap-1 text-ink hover:underline">
                {c.owner.legalName}
                {c.owner.verified ? <VerifiedMark /> : null}
              </Link>
            </span>
          ) : null}
          <span className="font-mono text-xs tabular-nums">{plural(c.itemCount, "entry", "entries")}</span>
        </p>
        {c.isOwner ? <CollectionManage id={c.id} name={c.name} description={c.description} visibility={c.visibility} /> : null}
      </header>
      <div className="px-4 pb-5 sm:px-6">
        <KindFilter path={`/saved/c/${c.id}`} kind={kind} />
      </div>
      <FeedSuspense key={kind ?? ""} fallback={<FeedSkeleton />}>
        <CollectionFeed viewer={{ id: viewer.id, role: viewer.role }} scope={scope} collectionId={c.id} owner={c.isOwner} />
      </FeedSuspense>
    </Page>
  );
}

async function CollectionFeed({
  viewer,
  scope,
  collectionId,
  owner,
}: {
  viewer: { id: string; role: Role };
  scope: CollectionScope;
  collectionId: string;
  owner: boolean;
}) {
  // The page already checked the viewer may see this collection; `scope` still goes to MoreEntries, which checks again.
  const page = await loadResolvedFeedPage(await getDb(), feedViewer(viewer), scope, collectionId);
  const own = owner ? collectionId : undefined;
  if (page.cards.length === 0) {
    return scope.kind ? (
      <EmptyState
        title="Nothing of this type"
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={`/saved/c/${collectionId}`}>Clear filter</Link>
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={<FolderSimpleIcon />}
        title="Nothing here yet"
        body={owner ? "Use the collection button on any entry or feed row to add it here." : "This collection has no entries you can see."}
        action={
          owner ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/home?feed=discover">Open Discover</Link>
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <>
      <EntryList cards={page.cards} collectionId={own} />
      {page.nextCursor ? <MoreEntries scope={scope} cursor={page.nextCursor} collectionId={own} /> : <div className="pb-6" />}
    </>
  );
}
