import type { Metadata } from "next";
import Link from "next/link";
import { BookmarkSimpleIcon, LockSimpleIcon, UsersThreeIcon } from "@phosphor-icons/react/dist/ssr";
import { isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { countSaved, listMyCollections } from "@/lib/collections/service";
import { plural, relativeTime } from "@/lib/format";
import { Page, PageHeader } from "@/components/shell/page";
import { NewCollection } from "@/components/collections/new-collection";

export const metadata: Metadata = { title: "Saved" };

const row = "group grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-6 gap-y-1 px-4 py-4 transition-colors hover:bg-paper-2/60 focus-visible:bg-paper-2/60 sm:px-6";

/** The hub: everything bookmarked, then the member's collections. */
export default async function SavedPage() {
  const viewer = await requireActiveMember();
  const db = await getDb();
  const [saved, collections] = await Promise.all([countSaved(db, { id: viewer.id, staff: isStaff(viewer) }), listMyCollections(db, viewer.id)]);

  return (
    <Page>
      <PageHeader
        title="Saved"
        description="Bookmarks and collections. Bookmarks are private. A collection is private until you share it with members."
        actions={<NewCollection />}
      />
      <ul className="divide-y divide-rule border-y border-rule">
        <li>
          <Link href="/saved/all" className={row}>
            <span className="min-w-0">
              <span className="type-display flex items-center gap-2 text-[1.375rem] leading-tight text-ink">
                <BookmarkSimpleIcon aria-hidden className="size-4 text-ink-3" />
                All saved
              </span>
              <span className="mt-1 block text-[13px] text-ink-3">Everything you have bookmarked, newest first.</span>
            </span>
            <span className="type-meta" aria-label={plural(saved, "entry", "entries")}>
              {saved}
            </span>
          </Link>
        </li>
        {collections.map((c) => (
          <li key={c.id}>
            <Link href={`/saved/c/${c.id}`} className={row}>
              <span className="min-w-0">
                <span className="type-display block truncate text-[1.375rem] leading-tight text-ink">{c.name}</span>
                {c.description ? <span className="mt-1 line-clamp-1 block text-[13px] text-ink-2">{c.description}</span> : null}
                <span className="mt-1.5 flex items-center gap-1.5 text-xs text-ink-3">
                  {c.visibility === "private" ? <LockSimpleIcon aria-hidden className="size-3" /> : <UsersThreeIcon aria-hidden className="size-3" />}
                  {c.visibility === "private" ? "Only you" : "Members"}
                  <span aria-hidden>/</span>
                  <span>Updated {relativeTime(c.updatedAt)}</span>
                </span>
              </span>
              <span className="type-meta" aria-label={plural(c.itemCount, "entry", "entries")}>
                {c.itemCount}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {collections.length === 0 ? (
        <p className="max-w-[56ch] px-4 pt-5 text-sm leading-relaxed text-ink-3 sm:px-6">
          Collections group work by theme, like a reading list for a project. Start one with New collection, or use the collection button on any entry.
        </p>
      ) : null}
    </Page>
  );
}
