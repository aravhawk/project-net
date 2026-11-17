import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CaretLeftIcon } from "@phosphor-icons/react/dist/ssr";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getMemberDossier } from "@/lib/moderation/queries";
import { memberActionBlock } from "@/lib/moderation/authz";
import { PROVIDER_LABEL, ROLE_LABEL, STATUS_LABEL, auditActionLabel } from "@/lib/moderation/labels";
import { longDate, memberNo, plural, relativeTime } from "@/lib/format";
import { ConsoleSection, StatusMark, statusTone } from "@/components/admin/section";
import { Avatar } from "@/components/member/avatar";
import { MemberActions } from "@/components/moderation/member-actions";
import { VerifiedMark } from "@/components/member/verified-mark";

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  return { title: `@${handle}` };
}

const NAME_STATUS: Record<string, string> = {
  unchecked: "Not checked",
  auto_ok: "Matched the provider",
  pending: "Waiting for review",
  approved: "Approved by a moderator",
  rejected: "Rejected",
};

export default async function ModMemberPage({ params }: { params: Promise<{ handle: string }> }) {
  const viewer = await requireStaff();
  const { handle } = await params;
  const d = await getMemberDossier(await getDb(), handle);
  if (!d) notFound();
  const { user } = d;
  const deleted = user.status === "deleted";
  const blocked = deleted ? null : memberActionBlock(viewer, user);

  const facts: { label: string; value: React.ReactNode }[] = [
    { label: "Status", value: <StatusMark tone={statusTone(user.status)}>{STATUS_LABEL[user.status]}</StatusMark> },
    { label: "Role", value: ROLE_LABEL[user.role] },
    ...(deleted ? [] : [{ label: "Name check", value: NAME_STATUS[user.nameStatus] ?? user.nameStatus }]),
    ...(deleted ? [] : [{ label: "Email", value: <span className="font-mono text-[14px] break-all">{user.email}</span> }]),
    { label: "Joined", value: longDate(user.createdAt) },
    {
      label: "Invited by",
      value: d.inviter ? (
        <Link href={`/mod/members/${d.inviter.handle}`} className="text-signal underline underline-offset-2">
          {d.inviter.legalName}
          {d.inviter.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null} <span className="text-ink-3">@{d.inviter.handle}</span>
        </Link>
      ) : (
        "Nobody. Founding member."
      ),
    },
    { label: "Open invites", value: d.openInvites.toLocaleString("en") },
    {
      label: "Flags on their work",
      value: `${d.openFlagsAgainst} open, ${d.upheldAgainst} upheld`,
    },
    {
      label: "Reports about them",
      value:
        d.openReports > 0 ? (
          <Link href="/mod" className="text-signal underline underline-offset-2">
            {plural(d.openReports, "report")} open
          </Link>
        ) : (
          "None open"
        ),
    },
    ...(d.pendingAppealId
      ? [
          {
            label: "Appeal",
            value: (
              <Link href="/mod/appeals" className="text-signal underline underline-offset-2">
                Waiting for a decision
              </Link>
            ),
          },
        ]
      : []),
    {
      label: "Verified with",
      value:
        d.verifications.length === 0 ? (
          <span className="text-ink-3">Nothing yet</span>
        ) : (
          <ul className="grid gap-0.5">
            {d.verifications.map((v) => (
              <li key={`${v.provider}:${v.handle}`}>
                {PROVIDER_LABEL[v.provider] ?? v.provider} <span className="font-mono text-[13px]">{v.handle}</span>
                <span className="text-ink-3">{v.providerName ? `, shows “${v.providerName}”` : ", shows no name"}</span>
              </li>
            ))}
          </ul>
        ),
    },
  ];

  return (
    <div className="pt-4">
      <div className="px-4 sm:px-6">
        <Link href="/mod/members" className="inline-flex h-9 items-center gap-1 text-[14px] text-ink-2 hover:text-ink">
          <CaretLeftIcon className="size-3.5" aria-hidden /> Members
        </Link>
      </div>

      <header className="flex gap-5 px-4 pt-3 pb-6 sm:gap-7 sm:px-6">
        <Avatar name={d.self.legalName} src={d.self.avatarUrl} size={72} className="size-16 sm:size-[4.5rem]" />
        <div className="grid min-w-0 content-start gap-1">
          <p className="type-meta">Member {memberNo(user.memberNo)}</p>
          <h2 className="type-display text-[1.75rem] leading-[1.1] text-balance text-ink md:text-[2.25rem]">
            {d.self.legalName}
            {d.self.verified ? <VerifiedMark className="ml-2 inline-block size-6 align-baseline md:size-7" /> : null}
          </h2>
          {deleted ? (
            <p className="text-[15px] text-ink-3">Deleted account. Kept only so the invite lineage stays intact.</p>
          ) : (
            <p className="flex flex-wrap items-center gap-x-3 text-[15px] text-ink-3">
              <Link href={`/u/${user.handle}`} className="hover:text-ink hover:underline">
                @{user.handle}
              </Link>
            </p>
          )}
        </div>
      </header>

      <dl className="divide-y divide-rule border-y border-rule text-[15px]">
        {facts.map((f) => (
          <div key={f.label} className="grid gap-x-6 gap-y-0.5 px-4 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:items-baseline sm:px-6">
            <dt className="type-meta">{f.label}</dt>
            <dd className="min-w-0 text-ink-2">{f.value}</dd>
          </div>
        ))}
      </dl>

      <ConsoleSection title="Actions" description="Only an administrator can lift a ban or delete an account.">
        <div className="px-4 sm:px-6">
          {blocked ? (
            <p className="max-w-[56ch] text-[15px] leading-relaxed text-ink-2">{blocked}</p>
          ) : (
            <MemberActions
              memberId={user.id}
              handle={user.handle}
              name={d.self.legalName}
              status={user.status}
              openInvites={d.openInvites}
              inviterName={d.inviter?.legalName ?? null}
              canPenalizeInviter={Boolean(d.inviter) && d.inviterRole !== "founder"}
              canLiftBan={viewer.role === "founder"}
              canDelete={viewer.role === "founder"}
            />
          )}
        </div>
      </ConsoleSection>

      <ConsoleSection title="Invited" description={d.invitees.length === 0 ? "They have not brought anyone in yet." : `${plural(d.invitees.length, "member")} came in through them.`}>
        {d.invitees.length > 0 ? (
          <ul className="divide-y divide-rule border-y border-rule">
            {d.invitees.map((m) => (
              <li key={m.id}>
                <Link href={`/mod/members/${m.handle}`} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-paper-2/60 sm:px-6">
                  <Avatar name={m.legalName} src={m.avatarUrl} size={28} />
                  <span className="min-w-0 flex-1 truncate text-[15px] text-ink">
                    {m.legalName}
                    {m.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null} {m.status === "deleted" ? null : <span className="text-ink-3">@{m.handle}</span>}
                    {m.status === "suspended" || m.status === "banned" ? (
                      <span className="ml-2 text-[13px] text-ink-3">{STATUS_LABEL[m.status]}</span>
                    ) : null}
                  </span>
                  <span className="type-meta shrink-0">{memberNo(m.memberNo)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </ConsoleSection>

      <ConsoleSection title="History">
        {d.history.length === 0 ? (
          <p className="px-4 text-[15px] text-ink-3 sm:px-6">Nothing has been done to this account.</p>
        ) : (
          <ol className="divide-y divide-rule border-y border-rule">
            {d.history.map((h) => (
              <li key={h.id} className="grid gap-x-6 gap-y-0.5 px-4 py-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:px-6">
                <p className="type-meta">{relativeTime(h.createdAt)}</p>
                <div className="grid gap-0.5 text-[15px]">
                  <p className="text-ink">
                    {auditActionLabel(h.action)}
                    <span className="text-ink-3">
                      {" "}
                      by {h.actor ? h.actor.legalName : "the system"}
                      {h.actor?.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
                    </span>
                  </p>
                  {h.reason ? <p className="max-w-[62ch] text-[14px] leading-snug text-ink-2">{h.reason}</p> : null}
                </div>
              </li>
            ))}
          </ol>
        )}
      </ConsoleSection>
    </div>
  );
}
