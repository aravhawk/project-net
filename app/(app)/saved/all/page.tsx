import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { BookmarkSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { parseKind, pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadFeedPage, type FeedScope } from "@/lib/feed/scope";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { EntryList } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { KindFilter } from "@/components/feed/kind-filter";
import { MoreEntries } from "@/components/feed/more-entries";
import { FeedSkeleton } from "@/components/feed/skeleton";

export const metadata: Metadata = { title: "All saved" };

export default async function SavedPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireActiveMember();
  const kind = parseKind(pick((await searchParams).kind));
  const scope: FeedScope = { feed: "saved", kind };
  return (
    <Page>
      <PageHeader
        title="All saved"
        description="Entries you have bookmarked, newest first. Only you can see this list."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/saved">Collections</Link>
          </Button>
        }
      />
      <div className="px-4 pb-5 sm:px-6">
        <KindFilter path="/saved/all" kind={kind} />
      </div>
      <Suspense key={kind ?? ""} fallback={<FeedSkeleton />}>
        <SavedFeed viewer={{ id: viewer.id, role: viewer.role }} scope={scope} />
      </Suspense>
    </Page>
  );
}

async function SavedFeed({ viewer, scope }: { viewer: { id: string; role: "member" | "moderator" | "founder" }; scope: FeedScope }) {
  const page = await loadFeedPage(await getDb(), feedViewer(viewer), scope);
  if (page.cards.length === 0) {
    return scope.kind ? (
      <EmptyState
        icon={<BookmarkSimpleIcon />}
        title="Nothing saved of this type"
        action={
          <Button asChild variant="outline" size="sm">
            <Link href="/saved/all">Clear filter</Link>
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={<BookmarkSimpleIcon />}
        title="Nothing saved yet"
        body="Use the bookmark on any entry to keep it here for later."
        action={
          <Button asChild variant="outline" size="sm">
            <Link href="/home?feed=discover">Open Discover</Link>
          </Button>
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
