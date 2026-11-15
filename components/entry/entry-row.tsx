import Link from "next/link";
import { CheckCircleIcon, EyeSlashIcon } from "@phosphor-icons/react/dist/ssr";
import type { EntryCard } from "@/lib/entries/cards";
import { shortTime, longDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/member/avatar";
import { MemberName } from "@/components/member/member-name";
import { KindMark, ProjectStatusTrack } from "./kind-mark";
import { CollectionPicker } from "@/components/collections/collection-picker";
import { RemoveFromCollection } from "@/components/collections/remove-from-collection";
import { BookmarkButton, CommentCount, SignalButton } from "./entry-actions";

/**
 * One entry in a feed. Rows are separated by the parent list's hairlines (use <EntryList>).
 * The whole row is clickable through a stretched title link; inner controls sit above it (z-10).
 */
export function EntryRow({
  card,
  showSpace = true,
  collectionId,
}: {
  card: EntryCard;
  showSpace?: boolean;
  /** Set on the owner's view of a collection: adds a Remove control to each row. */
  collectionId?: string;
}) {
  const href = `/e/${card.id}`;
  const isNote = card.kind === "note";
  const heading =
    card.title ?? (card.kind === "update" && card.parent?.title ? `Update to ${card.parent.title}` : null);

  return (
    <article className="group relative grid gap-3 px-4 py-5 transition-[background-color,opacity] hover:bg-paper-2/60 has-[[data-removed=true]]:[&>div]:opacity-50 has-[[data-removed=true]]:[&>header]:opacity-50 sm:px-6">
      <header className="flex min-w-0 items-center gap-x-3 gap-y-1 text-xs">
        <KindMark kind={card.kind} />
        {card.kind === "project" && card.projectStatus ? <ProjectStatusTrack status={card.projectStatus} /> : null}
        {card.kind === "ask" && card.resolved ? (
          <span className="inline-flex items-center gap-1 font-mono text-signal">
            <CheckCircleIcon weight="fill" className="size-3.5" /> Answered
          </span>
        ) : null}
        {showSpace ? (
          <Link
            href={`/s/${card.space.slug}`}
            className="relative z-10 hidden truncate text-ink-3 hover:text-ink hover:underline sm:inline"
          >
            {card.space.name}
          </Link>
        ) : null}
        <time
          dateTime={card.publishedAt.toISOString()}
          title={longDate(card.publishedAt)}
          className="ml-auto shrink-0 font-mono text-ink-3"
        >
          {shortTime(card.publishedAt)}
        </time>
      </header>

      <div className={cn("grid gap-4", card.coverUrl && "sm:grid-cols-[minmax(0,1fr)_9.5rem]")}>
        <div className="min-w-0">
          {card.kind === "update" && card.parent && card.title ? (
            <Link
              href={`/e/${card.parent.id}`}
              className="relative z-10 -mt-2 mb-0 block truncate py-2 text-[13px] text-ink-3 hover:text-ink sm:mt-0 sm:mb-1 sm:py-0"
            >
              {card.parent.title}
            </Link>
          ) : null}
          {heading && !isNote ? (
            <h2 className="type-display text-[1.375rem] leading-[1.2] text-pretty text-ink sm:text-[1.5rem]">
              <Link href={href} data-entry-link className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-signal">
                {heading}
              </Link>
            </h2>
          ) : null}
          {isNote ? (
            <p className="text-[15px] leading-relaxed text-ink">
              <Link href={href} data-entry-link className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-signal">
                {card.excerpt}
              </Link>
            </p>
          ) : (card.summary || card.excerpt) ? (
            <p className="mt-1.5 line-clamp-3 text-[15px] leading-relaxed text-ink-2">{card.summary || card.excerpt}</p>
          ) : null}
          {card.hidden ? (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-danger-wash px-2 py-1 text-xs text-danger">
              <EyeSlashIcon className="size-3.5" /> Hidden pending review. Only you and moderators can see this.
            </p>
          ) : null}
        </div>
        {card.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={card.coverUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="hidden aspect-[4/3] w-full rounded-md bg-paper-3 object-cover outline outline-1 -outline-offset-1 outline-ink/10 sm:block"
          />
        ) : null}
      </div>

      <footer className="flex min-w-0 items-center gap-2 text-[13px] max-sm:-my-2.5">
        <Avatar name={card.author.legalName} src={card.author.avatarUrl} size={20} />
        <MemberName member={card.author} className="min-w-0 max-sm:py-2.5" handleClassName="max-sm:hidden" />
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {collectionId ? <RemoveFromCollection collectionId={collectionId} entryId={card.id} /> : null}
          <SignalButton entryId={card.id} count={card.signalCount} active={card.viewerSignaled} />
          <CommentCount entryId={card.id} count={card.commentCount} />
          <BookmarkButton entryId={card.id} active={card.viewerBookmarked} />
          <CollectionPicker entryId={card.id} />
        </div>
      </footer>
    </article>
  );
}

export function EntryList({
  cards,
  showSpace = true,
  empty,
  collectionId,
}: {
  cards: EntryCard[];
  showSpace?: boolean;
  empty?: React.ReactNode;
  collectionId?: string;
}) {
  if (cards.length === 0) return <>{empty ?? null}</>;
  return (
    <div className="divide-y divide-rule border-y border-rule">
      {cards.map((c) => (
        <EntryRow key={c.id} card={c} showSpace={showSpace} collectionId={collectionId} />
      ))}
    </div>
  );
}
