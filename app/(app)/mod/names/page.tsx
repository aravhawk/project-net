import type { Metadata } from "next";
import Link from "next/link";
import { GithubLogoIcon, GlobeIcon, IdentificationCardIcon, SealCheckIcon, UserListIcon } from "@phosphor-icons/react/dist/ssr";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listNameReviews, type PendingNameReview } from "@/lib/moderation/queries";
import { NAME_REVIEW_REASON_LABEL, PROVIDER_LABEL, STATUS_LABEL } from "@/lib/moderation/labels";
import { relativeTime } from "@/lib/format";
import { safeUrl } from "@/lib/profile/queries";
import { ConsoleSection } from "@/components/admin/section";
import { EmptyState } from "@/components/shell/page";
import { StaffMember } from "@/components/moderation/staff-member";
import { NameActions } from "@/components/moderation/review-actions";

export const metadata: Metadata = { title: "Names" };

const PROVIDER_ICON = { github: GithubLogoIcon, orcid: IdentificationCardIcon, domain: GlobeIcon } as const;

export default async function NamesPage() {
  await requireStaff();
  const reviews = await listNameReviews(await getDb());

  return (
    <ConsoleSection
      title="Name reviews"
      description="A name is queued when it differs from the verified provider, or the provider shows none. Nothing is rejected automatically. Approving activates a member who is already verified."
    >
      {reviews.length === 0 ? (
        <EmptyState icon={<UserListIcon />} title="No names to review" body="Names that need a human decision will wait here." />
      ) : (
        <ol className="divide-y divide-rule border-y border-rule">
          {reviews.map((r) => (
            <li key={r.id}>
              <ReviewRow review={r} />
            </li>
          ))}
        </ol>
      )}
    </ConsoleSection>
  );
}

function ReviewRow({ review: r }: { review: PendingNameReview }) {
  return (
    <article aria-label={`Name review for ${r.submittedName}`} className="grid gap-5 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10">
      <div className="grid min-w-0 content-start gap-4">
        <p className="type-meta flex flex-wrap gap-x-3 gap-y-1">
          <span>{NAME_REVIEW_REASON_LABEL[r.reason] ?? r.reason}</span>
          <span>Queued {relativeTime(r.createdAt)}</span>
          <span>{STATUS_LABEL[r.status] ?? r.status}</span>
        </p>

        <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <dt className="type-meta">Submitted name</dt>
            <dd className="type-display text-[1.5rem] leading-[1.2] text-ink">{r.submittedName}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="type-meta">Name at the provider</dt>
            <dd className="text-[1rem] leading-snug text-ink">
              {r.providerNames.length > 0 ? (
                <ul className="grid gap-0.5">
                  {r.providerNames.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              ) : (
                <span className="text-ink-3">No name shown</span>
              )}
            </dd>
          </div>
        </dl>

        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
          <span>Member</span>
          {r.member ? <StaffMember member={r.member} /> : <span>removed</span>}
          {r.member && r.member.status !== "deleted" ? (
            <Link href={`/mod/members/${r.member.handle}`} className="text-signal underline underline-offset-2">
              Review member
            </Link>
          ) : null}
        </p>

        <div>
          <p className="text-[13px] font-medium text-ink">Verifications</p>
          {r.verifications.length === 0 ? (
            <p className="mt-1 text-[14px] text-ink-3">None yet.</p>
          ) : (
            <ul className="mt-1.5 grid gap-1.5">
              {r.verifications.map((v) => {
                const Icon = PROVIDER_ICON[v.provider as keyof typeof PROVIDER_ICON] ?? SealCheckIcon;
                return (
                  <li key={`${v.provider}:${v.handle}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] text-ink-2">
                    <Icon className="size-4 text-ink-3" aria-hidden />
                    <span>{PROVIDER_LABEL[v.provider] ?? v.provider}</span>
                    {safeUrl(v.profileUrl) ? (
                      <a href={safeUrl(v.profileUrl)!} target="_blank" rel="noopener noreferrer nofollow" className="font-mono text-[13px] text-signal underline underline-offset-2">
                        {v.handle ?? "profile"}
                      </a>
                    ) : (
                      <span className="font-mono text-[13px]">{v.handle}</span>
                    )}
                    <span className="text-ink-3">{v.providerName ? `shows “${v.providerName}”` : "shows no name"}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="lg:border-l lg:border-rule lg:pl-6">
        <NameActions reviewId={r.id} name={r.submittedName} />
        <p className="mt-2 max-w-[40ch] text-[13px] leading-snug text-ink-3">Reject suspends the member and tells them. Check the provider profile first.</p>
      </div>
    </article>
  );
}
