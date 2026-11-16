import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { HashIcon, MagnifyingGlassIcon, SpeakerSlashIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { activeTags, countTagEntries, normalizeTag, searchMembers, searchTags } from "@/lib/feed/queries";
import { buildHref, parseKind, parseStatus, pick, type SearchParams } from "@/lib/feed/params";
import { feedViewer, loadFeedPage, type FeedScope } from "@/lib/feed/scope";
import { excerpt, memberNo, plural } from "@/lib/format";
import { hasMutedTag } from "@/lib/social/mutes";
import { isFollowingTag } from "@/lib/social/tags";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { Avatar } from "@/components/member/avatar";

import { EntryList } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { KindFilter } from "@/components/feed/kind-filter";
import { MoreEntries } from "@/components/feed/more-entries";
import { FeedSkeleton, FeedSuspense } from "@/components/feed/skeleton";
import { SearchBox } from "@/components/search/search-box";
import { TagActions } from "@/components/social/tag-actions";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Search" };

export default async function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireActiveMember();
  const sp = await searchParams;
  const q = (pick(sp.q) ?? "").trim().slice(0, 200);
  const tag = normalizeTag(pick(sp.tag) ?? "").slice(0, 60);
  const kind = parseKind(pick(sp.kind));
  const status = kind === "project" ? parseStatus(pick(sp.status)) : undefined;
  const fv = feedViewer(viewer);

  // "#robotics" typed into the box opens the tag page.
  if (!tag && /^#[a-z0-9-]{1,32}$/i.test(q)) redirect(`/search?tag=${encodeURIComponent(q.slice(1).toLowerCase())}`);

  // Tag mode takes precedence and ignores the text query.
  if (tag) {
    const db = await getDb();
    const [total, following, muted] = await Promise.all([
      countTagEntries(db, fv, tag),
      isFollowingTag(db, viewer.id, tag).catch(() => false),
      hasMutedTag(db, viewer.id, tag).catch(() => false),
    ]);
    const scope: FeedScope = { feed: "tag", tag, kind, status };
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
          <KindFilter path="/search" params={{ tag }} kind={kind} status={status} />
        </div>
        <FeedSuspense key={`${tag}|${kind ?? ""}|${status ?? ""}`} fallback={<FeedSkeleton />}>
          <ResultFeed viewer={{ id: viewer.id, role: viewer.role }} scope={scope} emptyTitle="Nothing with this tag yet" clearHref={buildHref("/search", { tag })} />
        </FeedSuspense>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title="Search" />
      <div className="grid gap-4 px-4 pb-6 sm:px-6">
        <SearchBox defaultValue={q} kind={kind} />
        {q ? <KindFilter path="/search" params={{ q }} kind={kind} status={status} /> : null}
        {!q ? (
          <p className="max-w-[60ch] text-[13px] leading-relaxed text-ink-3">
            Search finds members by name or handle, tags, and entries by title, summary, and text. Put a phrase in quotes, or a minus sign before a word to leave it out. Start with # to open a tag.
          </p>
        ) : null}
      </div>
      {q ? (
        <FeedSuspense key={`${q}|${kind ?? ""}|${status ?? ""}`} fallback={<FeedSkeleton rows={3} />}>
          <Results q={q} kind={kind} status={status} viewer={{ id: viewer.id, role: viewer.role }} />
        </FeedSuspense>
      ) : (
        <FeedSuspense fallback={null}>
          <ActiveTags />
        </FeedSuspense>
      )}
    </Page>
  );
}

function TagChips({ tags }: { tags: { tag: string; count: number }[] }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {tags.map((t) => (
        <li key={t.tag}>
          <Link
            href={`/search?tag=${encodeURIComponent(t.tag)}`}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-rule px-3 text-[13px] text-ink-2 transition-colors hover:border-rule-strong hover:bg-paper-2 hover:text-ink sm:h-8"
          >
            <span className="font-mono">#{t.tag}</span>
            <span className="font-mono text-ink-3">{t.count}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

async function ActiveTags() {
  const tags = await activeTags(await getDb());
  if (tags.length === 0) return null;
  return (
    <section aria-labelledby="active-tags" className="grid gap-3 px-4 sm:px-6">
      <h2 id="active-tags" className="text-sm font-semibold text-ink">
        Active tags this month
      </h2>
      <TagChips tags={tags} />
    </section>
  );
}

async function Results({
  q,
  kind,
  status,
  viewer,
}: {
  q: string;
  kind?: ReturnType<typeof parseKind>;
  status?: ReturnType<typeof parseStatus>;
  viewer: { id: string; role: "member" | "moderator" | "founder" };
}) {
  const db = await getDb();
  const fv = feedViewer(viewer);
  const scope: FeedScope = { feed: "search", q, kind, status };
  const [members, tags, page] = await Promise.all([
    kind ? Promise.resolve([]) : searchMembers(db, fv, q),
    kind ? Promise.resolve([]) : searchTags(db, fv, q, 6),
    loadFeedPage(db, fv, scope),
  ]);

  if (members.length === 0 && tags.length === 0 && page.cards.length === 0) {
    return (
      <EmptyState
        icon={<MagnifyingGlassIcon />}
        title={`Nothing found for “${q}”`}
        body="Check the spelling, try fewer words, or search for a handle without the @. Search covers members, tags, titles, summaries, and entry text."
        action={
          kind ? (
            <Button asChild variant="outline" size="sm">
              <Link href={buildHref("/search", { q })}>Clear filter</Link>
            </Button>
          ) : undefined
        }
      />
    );
  }

  return (
    <div className="grid grid-cols-1 gap-10">
      {tags.length > 0 ? (
        <section aria-labelledby="tags-h" className="grid gap-3 px-4 sm:px-6">
          <h2 id="tags-h" className="text-sm font-semibold text-ink">
            Tags
          </h2>
          <TagChips tags={tags} />
        </section>
      ) : null}
      {members.length > 0 ? (
        <section aria-labelledby="members-h">
          <h2 id="members-h" className="px-4 pb-3 text-sm font-semibold text-ink sm:px-6">
            Members
          </h2>
          <ul className="divide-y divide-rule border-y border-rule">
            {members.map((m) => (
              <li key={m.id}>
                <Link href={`/u/${m.handle}`} className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-paper-2/60 sm:px-6">
                  <Avatar name={m.legalName} src={m.avatarUrl} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 text-[15px] font-medium text-ink">
                      <span className="truncate">{m.legalName}</span>
                      {m.verified ? <VerifiedMark /> : null}
                      <span className="truncate font-normal text-ink-3">@{m.handle}</span>
                    </span>
                    <span className="block truncate text-[13px] text-ink-2">{m.bio ? excerpt(m.bio, 120) : m.location || " "}</span>
                  </span>
                  <span className="type-meta hidden shrink-0 sm:block">{memberNo(m.memberNo)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {page.cards.length > 0 ? (
        <section aria-labelledby="entries-h">
          <h2 id="entries-h" className="px-4 pb-3 text-sm font-semibold text-ink sm:px-6">
            Entries
          </h2>
          <EntryList cards={page.cards} />
          {page.nextCursor ? <MoreEntries scope={scope} cursor={page.nextCursor} /> : <div className="pb-6" />}
        </section>
      ) : kind ? null : (
        <section aria-labelledby="entries-h">
          <h2 id="entries-h" className="px-4 pb-3 text-sm font-semibold text-ink sm:px-6">
            Entries
          </h2>
          <p className="px-4 text-[15px] text-ink-2 sm:px-6">No entries match.</p>
        </section>
      )}
    </div>
  );
}

async function ResultFeed({
  viewer,
  scope,
  emptyTitle,
  clearHref,
}: {
  viewer: { id: string; role: "member" | "moderator" | "founder" };
  scope: FeedScope;
  emptyTitle: string;
  clearHref: string;
}) {
  const page = await loadFeedPage(await getDb(), feedViewer(viewer), scope);
  if (page.cards.length === 0) {
    return (
      <EmptyState
        title={scope.kind ? "Nothing of this type" : emptyTitle}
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
