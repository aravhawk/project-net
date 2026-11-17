import type { Metadata } from "next";
import Link from "next/link";
import { ChatsIcon } from "@phosphor-icons/react/dist/ssr";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listAppeals, type StaffAppeal } from "@/lib/moderation/appeals";
import { longDate, relativeTime } from "@/lib/format";
import { ConsoleSection } from "@/components/admin/section";
import { EmptyState } from "@/components/shell/page";
import { StaffMember } from "@/components/moderation/staff-member";
import { AppealActions } from "@/components/moderation/report-actions";
import { isStaffRole, type Role } from "@/lib/roles";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Appeals" };

const NOTICE_WORD = {
  suspended: "Suspended",
  banned: "Banned",
  name_rejected: "Suspended after a name review",
  unknown: "Not available",
} as const;

export default async function AppealsPage() {
  const viewer = await requireStaff();
  const { pending, decided } = await listAppeals(await getDb());

  return (
    <>
      <ConsoleSection
        title="Appeals"
        description="Approving reinstates the member. Rejecting needs a response they can read."
      >
        {pending.length === 0 ? (
          <EmptyState icon={<ChatsIcon />} title="No appeals waiting" body="When a suspended or removed member appeals, it will wait here." />
        ) : (
          <ol className="divide-y divide-rule border-y border-rule">
            {pending.map((a) => (
              <li key={a.id}>
                <AppealRow appeal={a} viewerRole={viewer.role} />
              </li>
            ))}
          </ol>
        )}
      </ConsoleSection>

      {decided.length > 0 ? (
        <ConsoleSection title="Recently decided">
          <ol className="divide-y divide-rule border-y border-rule">
            {decided.map((a) => (
              <li key={a.id} className="grid gap-x-6 gap-y-1 px-4 py-4 sm:px-6 md:grid-cols-[11rem_minmax(0,1fr)]">
                <p className="type-meta">
                  {a.status === "approved" ? "Approved" : "Rejected"} {a.reviewedAt ? relativeTime(a.reviewedAt) : ""}
                </p>
                <div className="grid min-w-0 gap-1 text-[15px]">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink">
                    {a.member ? <StaffMember member={a.member} /> : <span>A removed member</span>}
                    {a.member && a.member.status !== "deleted" ? (
                      <Link href={`/mod/members/${a.member.handle}`} className="text-[13px] text-signal underline underline-offset-2">
                        Open member
                      </Link>
                    ) : null}
                    <span className="text-[13px] text-ink-3">
                      {a.reviewer ? `by ${a.reviewer.legalName}` : ""}
                      {a.reviewer?.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
                    </span>
                  </p>
                  {a.response ? <p className="max-w-[62ch] text-[14px] leading-snug text-ink-2">{a.response}</p> : null}
                </div>
              </li>
            ))}
          </ol>
        </ConsoleSection>
      ) : null}
    </>
  );
}

function AppealRow({ appeal: a, viewerRole }: { appeal: StaffAppeal; viewerRole: Role }) {
  const banned = a.memberStatus === "banned";
  const deleted = a.memberStatus === "deleted";
  const name = a.member?.legalName ?? "this member";
  const canDecide = !deleted && (viewerRole === "founder" ? a.memberRole !== "founder" : !banned && !isStaffRole(a.memberRole));
  return (
    <article aria-label={`Appeal from ${name}`} className="grid gap-5 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10">
      <div className="grid min-w-0 content-start gap-4">
        <p className="type-meta flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>Appeal</span>
          <span>Sent {relativeTime(a.createdAt)}</span>
          {a.earlier > 0 ? <span>{a.earlier === 1 ? "1 earlier appeal" : `${a.earlier} earlier appeals`}</span> : null}
        </p>

        <div className="grid gap-1">
          <h3 className="type-display text-[1.5rem] leading-[1.2] text-ink">
            {a.member && !deleted ? (
              <Link href={`/mod/members/${a.member.handle}`} className="underline-offset-4 hover:underline">
                {a.member.legalName}
                {a.member.verified ? <VerifiedMark className="ml-1.5 inline-block size-5 align-baseline" /> : null}
              </Link>
            ) : (
              "Former member"
            )}
          </h3>
          {a.member && !deleted ? (
            <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-ink-3">
              <span className="font-mono">@{a.member.handle}</span>
              <span aria-hidden>·</span>
              <Link href={`/mod/members/${a.member.handle}`} className="text-signal underline underline-offset-2">
                Open member
              </Link>
            </p>
          ) : null}
        </div>

        <blockquote className="max-w-[62ch] border-l-2 border-rule-strong pl-4 text-[15px] leading-relaxed whitespace-pre-line text-ink">{a.body}</blockquote>

        <dl className="grid gap-x-8 gap-y-2 text-[14px] sm:grid-cols-[auto_minmax(0,1fr)]">
          <dt className="type-meta">What happened</dt>
          <dd className="text-ink-2">
            {NOTICE_WORD[a.notice.kind]}
            {a.notice.at ? <span className="text-ink-3">, {longDate(a.notice.at)}</span> : null}
          </dd>
          {a.notice.reason ? (
            <>
              <dt className="type-meta">Reason recorded</dt>
              <dd className="max-w-[62ch] text-ink-2">{a.notice.reason}</dd>
            </>
          ) : null}
        </dl>
      </div>

      <div className="lg:border-l lg:border-rule lg:pl-6">
        <AppealActions appealId={a.id} name={name} banned={banned} canDecide={canDecide} />
      </div>
    </article>
  );
}
