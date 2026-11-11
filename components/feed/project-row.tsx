import Link from "next/link";
import { ChatCircleIcon, LightningIcon } from "@phosphor-icons/react/dist/ssr";
import type { EntryCard } from "@/lib/entries/cards";
import { longDate } from "@/lib/format";
import { ProjectStatusTrack } from "@/components/entry/kind-mark";

/** Editorial index row for a project: status track and date in a margin column, title and summary beside it. */
export function ProjectRow({ card }: { card: EntryCard }) {
  const text = card.summary || card.excerpt;
  return (
    <article className="group relative grid gap-x-8 gap-y-2 px-4 py-6 transition-colors hover:bg-paper-2/60 sm:grid-cols-[9rem_minmax(0,1fr)] sm:px-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:grid sm:content-start sm:gap-2">
        {card.projectStatus ? <ProjectStatusTrack status={card.projectStatus} /> : null}
        <time dateTime={card.publishedAt.toISOString()} className="type-meta">
          {longDate(card.publishedAt)}
        </time>
      </div>
      <div className="min-w-0">
        <h2 className="type-display text-[1.5rem] leading-[1.2] text-pretty text-ink">
          <Link href={`/e/${card.id}`} className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-signal">
            {card.title ?? "Untitled project"}
          </Link>
        </h2>
        {text ? <p className="mt-1.5 line-clamp-2 text-[15px] leading-relaxed text-ink-2">{text}</p> : null}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-1.5 font-mono text-ink-3" title="Signals">
            <LightningIcon className="size-3.5" aria-hidden />
            <span className="sr-only">Signals </span>
            {card.signalCount}
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-ink-3">
            <ChatCircleIcon className="size-3.5" aria-hidden />
            <span className="sr-only">Comments </span>
            {card.commentCount}
          </span>
          {card.tags.slice(0, 4).map((t) => (
            <Link key={t} href={`/search?tag=${encodeURIComponent(t)}`} className="relative z-10 font-mono text-ink-3 hover:text-ink hover:underline max-sm:-my-3 max-sm:py-3">
              #{t}
            </Link>
          ))}
        </div>
      </div>
    </article>
  );
}
