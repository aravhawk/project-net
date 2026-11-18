import type { Metadata } from "next";
import Link from "next/link";
import { MagnifyingGlassIcon, UsersIcon } from "@phosphor-icons/react/dist/ssr";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listMemberOverview, searchMembers, type StaffRef } from "@/lib/moderation/queries";
import { pick, type SearchParams } from "@/lib/feed/params";
import { memberNo } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/moderation/labels";
import { ConsoleSection } from "@/components/admin/section";
import { EmptyState } from "@/components/shell/page";
import { Avatar } from "@/components/member/avatar";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Members" };

export default async function ModMembersPage({ searchParams }: { searchParams: SearchParams }) {
  await requireStaff();
  const q = (pick((await searchParams).q) ?? "").trim().slice(0, 80);
  const db = await getDb();
  const [results, overview] = await Promise.all([q ? searchMembers(db, q) : Promise.resolve([]), q ? null : listMemberOverview(db)]);

  return (
    <>
      <ConsoleSection title="Find a member">
        <form action="/mod/members" method="get" role="search" className="flex flex-wrap items-end gap-3 px-4 pb-6 sm:px-6">
          <Field label="Name, handle or email" htmlFor="member-q" className="w-full max-w-sm">
            <Input id="member-q" name="q" type="search" defaultValue={q} autoComplete="off" />
          </Field>
          <Button type="submit" variant="outline" data-haptic="selection">
            <MagnifyingGlassIcon aria-hidden /> Search
          </Button>
        </form>

        {q ? (
          results.length === 0 ? (
            <EmptyState icon={<UsersIcon />} title="No members found" body={`Nobody matches "${q}". Try a handle without the @, or part of a name.`} />
          ) : (
            <MemberList members={results} label={`${results.length} results`} />
          )
        ) : null}
      </ConsoleSection>

      {overview ? (
        <>
          <ConsoleSection title="Suspended now">
            {overview.suspended.length === 0 ? (
              <p className="px-4 text-[15px] text-ink-3 sm:px-6">Nobody is suspended.</p>
            ) : (
              <MemberList members={overview.suspended} label="Suspended members" />
            )}
          </ConsoleSection>
          <ConsoleSection title="Newest members">
            {overview.newest.length === 0 ? (
              <p className="px-4 text-[15px] text-ink-3 sm:px-6">Nobody has joined yet.</p>
            ) : (
              <MemberList members={overview.newest} label="Newest members" />
            )}
          </ConsoleSection>
        </>
      ) : null}
    </>
  );
}

function MemberList({ members, label }: { members: StaffRef[]; label: string }) {
  return (
    <ul className="divide-y divide-rule border-y border-rule" aria-label={label}>
      {members.map((m) => (
        <li key={m.id}>
          <Link href={`/mod/members/${m.handle}`} className="flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-paper-2/60 sm:px-6">
            <Avatar name={m.legalName} src={m.avatarUrl} size={40} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex min-w-0 items-center gap-1">
                <span className="truncate font-medium text-ink">{m.legalName}</span>
                {m.verified ? <VerifiedMark /> : null}
              </span>
              <span className="truncate text-[13px] text-ink-3">
                {m.status === "deleted" ? "Deleted account" : `@${m.handle}`}
                {m.status === "suspended" || m.status === "banned" ? `, ${STATUS_LABEL[m.status].toLowerCase()}` : ""}
              </span>
            </span>
            <span className="type-meta shrink-0">{memberNo(m.memberNo)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
