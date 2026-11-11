import Link from "next/link";
import { FolderSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import type { CollectionSummary } from "@/lib/collections/service";
import { plural } from "@/lib/format";

/** A small section on a profile: the member's collections that are shared with members. Renders nothing when empty. */
export function ProfileCollections({ collections, isSelf }: { collections: CollectionSummary[]; isSelf: boolean }) {
  if (collections.length === 0) return null;
  const shown = collections.slice(0, 6);
  return (
    <section aria-labelledby="profile-collections" className="mx-4 mb-6 sm:mx-6">
      <div className="flex items-baseline justify-between gap-3 pb-2">
        <h2 id="profile-collections" className="text-sm font-semibold text-ink">
          Collections
        </h2>
        {isSelf ? (
          <Link href="/saved" className="text-[13px] text-ink-3 hover:text-ink hover:underline">
            Manage
          </Link>
        ) : null}
      </div>
      <ul className="divide-y divide-rule border-y border-rule">
        {shown.map((c) => (
          <li key={c.id}>
            <Link href={`/saved/c/${c.id}`} className="group flex items-center gap-3 py-2.5 text-[15px] text-ink hover:text-signal">
              <FolderSimpleIcon aria-hidden className="size-4 shrink-0 text-ink-3 group-hover:text-signal" />
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <span className="type-meta shrink-0" aria-label={plural(c.itemCount, "entry", "entries")}>
                {c.itemCount}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {collections.length > shown.length ? <p className="pt-2 text-[13px] text-ink-3">And {collections.length - shown.length} more.</p> : null}
    </section>
  );
}
