import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { HashIcon, SpeakerSlashIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { countTagEntries, normalizeTag } from "@/lib/feed/queries";
import { buildHref, parseKind, parseStatus, pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadFeedPage, type FeedScope } from "@/lib/feed/scope";
import { plural } from "@/lib/format";
import { hasMutedTag } from "@/lib/social/mutes";
import { isFollowingTag } from "@/lib/social/tags";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { EntryList } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { KindFilter } from "@/components/feed/kind-filter";
import { MoreEntries } from "@/components/feed/more-entries";
import { FeedSkeleton, FeedSuspense } from "@/components/feed/skeleton";
import { TagActions } from "@/components/social/tag-actions";
import type { Role } from "@/lib/roles";

function readTag(param: string) {
  try {
    return decodeURIComponent(param);
  } catch {
    return param;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ tag: string }> }): Promise<Metadata> {
  const tag = normalizeTag(readTag((await params).tag)).slice(0, 60);
  return { title: tag ? `#${tag}` : "Tag" };
}

/** Every entry carrying one tag. Tags are reached from entries, the search palette and the muted list. */
export default async function TagPage({ params, searchParams }: { params: Promise<{ tag: string }>; searchParams: SearchParams }) {
  const viewer = await requireActiveMember();
  const raw = readTag((await params).tag);
  const tag = normalizeTag(raw).slice(0, 60);
  if (!tag) notFound();
  if (tag !== raw) redirect(`/tags/${encodeURIComponent(tag)}`);
  const sp = await searchParams;
  const kind = parseKind(pick(sp.kind));
  const status = kind === "project" ? parseStatus(pick(sp.status)) : undefined;
  const fv = feedViewer(viewer);

  const db = await getDb();
  const [total, following, muted] = await Promise.all([
    countTagEntries(db, fv, tag),
    isFollowingTag(db, viewer.id, tag).catch(() => false),
    hasMutedTag(db, viewer.id, tag).catch(() => false),
  ]);
  const scope: FeedScope = { feed: "tag", tag, kind, status };
  const path = `/tags/${encodeURIComponent(tag)}`;
  return (
    <Page>
      <PageHeader
        title={<span className="inline-flex items-baseline gap-1"><HashIcon className="size-[0.7em] self-center text-ink-3" aria-hidden />{tag}</span>}
        description={`${plural(total, "entry", "entries")} with this tag.`}
        actions={<TagActions tag={tag} following={following} muted={muted} />}
      />
      <div className="grid gap-3 px-4 pb-5 sm:px-6">
        {muted ? (
          <p className="inline-flex max-w-[60ch] items-start gap-2 text-[13px] leading-relaxed text-ink-3">
            <SpeakerSlashIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            You muted this tag. Its entries stay out of Following, Discover, spaces, and search, and still show here.
          </p>
        ) : null}
        <KindFilter path={path} kind={kind} status={status} />
      </div>
      <FeedSuspense key={`${tag}|${kind ?? ""}|${status ?? ""}`} fallback={<FeedSkeleton />}>
        <TagFeed viewer={{ id: viewer.id, role: viewer.role }} scope={scope} clearHref={buildHref(path, {})} />
      </FeedSuspense>
    </Page>
  );
}

async function TagFeed({
  viewer,
  scope,
  clearHref,
}: {
  viewer: { id: string; role: Role };
  scope: FeedScope;
  clearHref: string;
}) {
  const page = await loadFeedPage(await getDb(), feedViewer(viewer), scope);
  if (page.cards.length === 0) {
    return (
      <EmptyState
        title={scope.kind ? "Nothing of this type" : "Nothing with this tag yet"}
        body={scope.kind ? undefined : "Entries appear here when members publish with this tag."}
        action={
          scope.kind ? (
            <Button asChild variant="outline" size="sm">
              <Link href={clearHref}>Clear filter</Link>
            </Button>
          ) : undefined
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
