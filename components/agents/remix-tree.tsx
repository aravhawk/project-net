import Link from "next/link";
import { MemberName } from "@/components/member/member-name";
import type { RemixTreeItem } from "@/lib/agents/remix";
import { longDate } from "@/lib/format";

const MAX_INDENT = 4;

/** The projects remixed from this one, as hairline rows that step in one level for each remix of a remix. Names only: who invited whom is never shown. */
export function RemixTree({ items, more = false }: { items: RemixTreeItem[]; more?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section id="remixes" aria-labelledby="remixes-title" className="mx-4 scroll-mt-20 border-t border-rule pt-8 sm:mx-6">
      <h2 id="remixes-title" className="type-display flex items-baseline gap-3 text-[1.625rem] text-ink">
        Remixes <span className="font-mono text-xs text-ink-3 tabular-nums">{items.length}{more ? "+" : ""}</span>
      </h2>
      <ul className="mt-5 divide-y divide-rule border-y border-rule">
        {items.map((item) => (
          <li key={item.id} style={{ paddingInlineStart: `${Math.min(item.depth - 1, MAX_INDENT) * 1.25}rem` }}>
            <div className={item.depth > 1 ? "grid gap-0.5 border-l border-rule-strong py-3 pl-3" : "grid gap-0.5 py-3"}>
              <Link href={`/e/${item.id}`} className="text-[15px] font-medium leading-snug text-ink underline-offset-4 hover:underline">
                {item.title ?? "Untitled project"}
              </Link>
              <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-[13px] text-ink-3">
                <MemberName member={item.author} showHandle={false} />
                <span aria-hidden>·</span>
                <time dateTime={item.publishedAt.toISOString()} className="font-mono text-xs">
                  {longDate(item.publishedAt)}
                </time>
              </p>
            </div>
          </li>
        ))}
      </ul>
      {more ? <p className="mt-3 text-[13px] text-ink-3">And more remixes than are listed here.</p> : null}
    </section>
  );
}
