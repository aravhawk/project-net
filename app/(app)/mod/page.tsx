import type { Metadata } from "next";
import Link from "next/link";
import { EyeSlashIcon, FlagIcon } from "@phosphor-icons/react/dist/ssr";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listFlagGroups, listMemberReports, type FlagGroup, type MemberReportGroup } from "@/lib/moderation/queries";
import { FLAG_REASON_LABEL } from "@/lib/moderation/labels";
import { KIND_LABEL, plural, relativeTime } from "@/lib/format";
import { memberActionBlock } from "@/lib/moderation/authz";
import { ConsoleSection } from "@/components/admin/section";
import { EmptyState } from "@/components/shell/page";
import { StaffMember } from "@/components/moderation/staff-member";
import { FlagActions } from "@/components/moderation/review-actions";
import { MemberReportActions } from "@/components/moderation/report-actions";
import { isStaffRole, type Role } from "@/lib/roles";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Flags" };

export default async function FlagsPage() {
  const viewer = await requireStaff();
  const db = await getDb();
  const [groups, reports] = await Promise.all([listFlagGroups(db), listMemberReports(db)]);
  const both = groups.length > 0 && reports.length > 0;

  return (
    <ConsoleSection
      title="Flags"
      description="Hidden items first. Member reports never hide anything."
    >
      {groups.length === 0 && reports.length === 0 ? (
        <EmptyState icon={<FlagIcon />} title="No open flags" body="When members flag an entry or comment, or report a member, it will wait here for review." />
      ) : (
        <div className="grid gap-8">
          {groups.length > 0 ? (
            <section aria-labelledby="flags-content">
              {both ? (
                <h3 id="flags-content" className="px-4 pb-2 text-[13px] font-medium text-ink-2 sm:px-6">
                  Entries and comments <span className="type-meta ml-1">{groups.length}</span>
                </h3>
              ) : null}
              <ol className="divide-y divide-rule border-y border-rule">
                {groups.map((g) => (
                  <li key={g.key}>
                    <FlagGroupRow group={g} canAct={viewer.role === "founder" || !isStaffRole(g.authorRole)} />
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {reports.length > 0 ? (
            <section aria-labelledby="flags-members">
              {both ? (
                <h3 id="flags-members" className="px-4 pb-2 text-[13px] font-medium text-ink-2 sm:px-6">
                  Members <span className="type-meta ml-1">{reports.length}</span>
                </h3>
              ) : null}
              <ol className="divide-y divide-rule border-y border-rule">
                {reports.map((g) => (
                  <li key={g.key}>
                    <MemberReportRow group={g} viewer={viewer} />
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </div>
      )}
    </ConsoleSection>
  );
}

function MemberReportRow({ group: g, viewer }: { group: MemberReportGroup; viewer: { id: string; role: Role } }) {
  const deleted = g.status === "deleted";
  const self = viewer.id === g.memberId;
  const canDismiss = !self && !(viewer.role === "moderator" && isStaffRole(g.role));
  const canAct = !deleted && memberActionBlock(viewer, { id: g.memberId, role: g.role }) === null;
  const note = self
    ? "These reports are about you. Another administrator reviews them."
    : !canDismiss
      ? "Only an administrator can review reports about a moderator or administrator."
      : deleted
        ? "This account was deleted. Dismiss the reports."
        : g.role === "founder"
          ? "Administrators can’t be changed from the console. You can dismiss or resolve these reports."
          : null;
  return (
    <article
      aria-label={`Member with ${plural(g.reports.length, "report")}`}
      className="grid gap-5 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10"
    >
      <div className="grid min-w-0 content-start gap-3">
        <p className="type-meta flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>Member</span>
          <span>
            {plural(g.reports.length, "report")}, weight {g.weight.toLocaleString("en", { maximumFractionDigits: 1 })}
          </span>
          <span>First reported {relativeTime(g.firstReportedAt)}</span>
          {g.status === "suspended" || g.status === "banned" ? <span className="text-danger">{g.status === "banned" ? "Banned" : "Suspended"}</span> : null}
        </p>
        <h3 className="type-display text-[1.5rem] leading-[1.2] text-ink">
          {g.member && !deleted ? (
            <Link href={`/mod/members/${g.member.handle}`} className="underline-offset-4 hover:underline">
              {g.member.legalName}
              {g.member.verified ? <VerifiedMark className="ml-1.5 inline-block size-5 align-baseline" /> : null}
            </Link>
          ) : (
            "Former member"
          )}
        </h3>
        {g.member && !deleted ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
            <span className="font-mono">@{g.member.handle}</span>
            <span aria-hidden>·</span>
            <Link href={`/mod/members/${g.member.handle}`} className="text-signal underline underline-offset-2">
              Open member
            </Link>
          </p>
        ) : null}

        <details className="group mt-1" open={g.reports.length <= 3}>
          <summary className="w-fit cursor-pointer text-[13px] font-medium text-ink-2 select-none hover:text-ink">
            Reasons <span className="group-open:hidden">({g.reports.length})</span>
          </summary>
          <ul className="mt-2 divide-y divide-rule border-y border-rule">
            {g.reports.map((f) => (
              <li key={f.id} className="grid gap-1 py-2.5">
                <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[14px]">
                  <span className="font-medium text-ink">{FLAG_REASON_LABEL[f.reason] ?? f.reason}</span>
                  <span className="type-meta">weight {f.weight}</span>
                  <span className="type-meta">{relativeTime(f.createdAt)}</span>
                  <span className="min-w-0 text-ink-3">{f.reporter ? <StaffMember member={f.reporter} /> : "a removed member"}</span>
                </p>
                {f.detail ? <p className="max-w-[62ch] text-[14px] leading-snug text-ink-2">{f.detail}</p> : null}
              </li>
            ))}
          </ul>
        </details>
      </div>

      <div className="lg:border-l lg:border-rule lg:pl-6">
        <MemberReportActions
          memberId={g.memberId}
          name={g.member?.legalName ?? "this member"}
          status={g.status}
          canAct={canAct}
          canDismiss={canDismiss}
          note={note}
        />
      </div>
    </article>
  );
}

function FlagGroupRow({ group: g, canAct }: { group: FlagGroup; canAct: boolean }) {
  const noun = g.targetType === "entry" ? (g.kind ? KIND_LABEL[g.kind as keyof typeof KIND_LABEL] : "Entry") : "Comment";
  return (
    <article aria-label={`${noun} with ${plural(g.flags.length, "flag")}`} className="grid gap-5 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10">
      <div className="grid min-w-0 content-start gap-3">
        <p className="type-meta flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{noun}</span>
          <span>
            {plural(g.flags.length, "flag")}, weight {g.weight.toLocaleString("en", { maximumFractionDigits: 1 })}
          </span>
          <span>First flagged {relativeTime(g.firstFlaggedAt)}</span>
          {g.hidden ? (
            <span className="inline-flex items-center gap-1 text-danger">
              <EyeSlashIcon className="size-3.5" aria-hidden /> Hidden
            </span>
          ) : null}
          {g.deleted ? <span>Deleted by author</span> : null}
        </p>

        {g.title ? (
          <h3 className="type-display text-[1.5rem] leading-[1.2] text-ink">
            <Link href={`/e/${g.entryId}`} className="underline-offset-4 hover:underline">
              {g.title}
            </Link>
          </h3>
        ) : null}
        {g.preview ? (
          <p className="max-w-[62ch] text-[15px] leading-relaxed text-ink-2">{g.preview}</p>
        ) : (
          <p className="text-[15px] text-ink-3">No text.</p>
        )}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
          <span>By</span>
          {g.author ? <StaffMember member={g.author} /> : <span>a removed member</span>}
          {g.author && g.author.status !== "deleted" ? (
            <Link href={`/mod/members/${g.author.handle}`} className="text-signal underline underline-offset-2">
              Review member
            </Link>
          ) : null}
          <span aria-hidden>·</span>
          <Link href={`/e/${g.entryId}`} className="text-signal underline underline-offset-2">
            {g.targetType === "entry" ? "Open entry" : "Open discussion"}
          </Link>
        </p>

        <details className="group mt-1" open={g.flags.length <= 3}>
          <summary className="w-fit cursor-pointer text-[13px] font-medium text-ink-2 select-none hover:text-ink">
            Reasons <span className="group-open:hidden">({g.flags.length})</span>
          </summary>
          <ul className="mt-2 divide-y divide-rule border-y border-rule">
            {g.flags.map((f) => (
              <li key={f.id} className="grid gap-1 py-2.5">
                <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[14px]">
                  <span className="font-medium text-ink">{FLAG_REASON_LABEL[f.reason] ?? f.reason}</span>
                  <span className="type-meta">weight {f.weight}</span>
                  <span className="type-meta">{relativeTime(f.createdAt)}</span>
                  <span className="min-w-0 text-ink-3">{f.flagger ? <StaffMember member={f.flagger} /> : "a removed member"}</span>
                </p>
                {f.detail ? <p className="max-w-[62ch] text-[14px] leading-snug text-ink-2">{f.detail}</p> : null}
              </li>
            ))}
          </ul>
        </details>
      </div>

      <div className="lg:border-l lg:border-rule lg:pl-6">
        <FlagActions targetType={g.targetType} targetId={g.targetId} hidden={g.hidden} canAct={canAct} />
      </div>
    </article>
  );
}
