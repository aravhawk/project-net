import type { Metadata } from "next";
import Link from "next/link";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listSpaces } from "@/lib/spaces/queries";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { JoinButton } from "@/components/spaces/join-button";

export const metadata: Metadata = { title: "Spaces" };

export default async function SpacesPage() {
  const viewer = await requireActiveMember();
  const spaces = await listSpaces(await getDb(), viewer.id);

  return (
    <Page wide>
      <PageHeader
        title="Spaces"
        description="Every entry belongs to one space. Joining a space brings its work into your Following feed."
      />
      {spaces.length === 0 ? (
        <EmptyState title="No spaces yet" body="Founders create spaces. Once there are some, they will be listed here." />
      ) : (
        <ol className="divide-y divide-rule border-y border-rule">
          {spaces.map((s, i) => (
            <li key={s.id} className="group relative grid gap-x-8 gap-y-4 px-4 py-7 transition-colors hover:bg-paper-2/60 sm:px-6 md:grid-cols-[2.5rem_minmax(0,1fr)_14rem] md:items-start">
              <span aria-hidden className="type-meta hidden pt-2 md:block">
                {String(i + 1).padStart(2, "0")}
              </span>
              <div className="min-w-0">
                <h2 className="type-display text-[1.75rem] leading-[1.15] text-ink md:text-[2rem]">
                  <Link href={`/s/${s.slug}`} className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-signal">
                    {s.name}
                  </Link>
                </h2>
                {s.description ? <p className="mt-2 max-w-[56ch] text-[15px] leading-relaxed text-ink-2">{s.description}</p> : null}
              </div>
              <div className="flex items-center justify-between gap-4 md:grid md:justify-items-end md:gap-4">
                <p className="type-meta grid gap-0.5 md:justify-items-end">
                  <span>{s.memberCount.toLocaleString("en")} {s.memberCount === 1 ? "member" : "members"}</span>
                  <span>{s.entriesThisWeek.toLocaleString("en")} new this week</span>
                </p>
                <JoinButton spaceId={s.id} name={s.name} joined={Boolean(s.role)} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </Page>
  );
}
