import Link from "next/link";
import { CaretRightIcon } from "@phosphor-icons/react/dist/ssr";
import { spaceStamp } from "@/lib/spaces/stamp";

/**
 * The spaces a member has joined, as tiles: a square stamp with the space's letters (like a member's avatar stamp), its
 * name, and a caret. Each tile is its own bordered, tappable block, so the list reads as places to go and does not blend
 * into the section heading above it. One column in the side rail, two when the rail drops below the feed.
 */
export function SpaceTiles({ spaces }: { spaces: { id: string; slug: string; name: string }[] }) {
  return (
    <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2 xl:grid-cols-1">
      {spaces.map((s) => (
        <li key={s.id}>
          <Link
            href={`/s/${s.slug}`}
            className="group flex min-h-14 items-center gap-3 rounded-md border border-rule bg-card p-2.5 transition-colors hover:border-rule-strong hover:bg-paper-2/60 focus-visible:border-signal focus-visible:ring-2 focus-visible:ring-signal/25 focus-visible:outline-none"
          >
            <span
              aria-hidden
              className="grid size-9 shrink-0 place-items-center rounded-md border border-rule-strong bg-paper-2 font-mono text-[12px] font-medium tracking-wide text-ink-2 transition-colors group-hover:border-signal/40 group-hover:bg-signal-wash group-hover:text-signal"
            >
              {spaceStamp(s.name)}
            </span>
            <span className="type-display min-w-0 flex-1 truncate text-[1.0625rem] leading-snug text-ink" title={s.name}>
              {s.name}
            </span>
            <CaretRightIcon aria-hidden className="size-4 shrink-0 text-ink-3 transition-colors group-hover:text-ink" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
