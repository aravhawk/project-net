import type { Metadata } from "next";
import Link from "next/link";
import { EyeSlashIcon, FlagIcon } from "@phosphor-icons/react/dist/ssr";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listFlagGroups, type FlagGroup } from "@/lib/moderation/queries";
import { FLAG_REASON_LABEL } from "@/lib/moderation/labels";
import { KIND_LABEL, plural, relativeTime } from "@/lib/format";
import { ConsoleSection } from "@/components/admin/section";
import { EmptyState } from "@/components/shell/page";
import { MemberName } from "@/components/member/member-name";
import { FlagActions } from "@/components/moderation/review-actions";

export const metadata: Metadata = { title: "Flags" };

export default async function FlagsPage() {
  const viewer = await requireStaff();
  const groups = await listFlagGroups(await getDb());

  return (
    <ConsoleSection
      title="Flags"
      description="Open flags grouped by what was flagged. Items hidden by flags come first, then the heaviest. Flaggers in the author's invite line count for nothing."
    >
      {groups.length === 0 ? (
        <EmptyState icon={<FlagIcon />} title="No open flags" body="When members flag an entry or comment, it will wait here for review." />
      ) : (
        <ol className="divide-y divide-rule border-y border-rule">
          {groups.map((g) => (
            <li key={g.key}>
              <FlagGroupRow group={g} canAct={viewer.role === "founder" || g.authorRole === "member"} />
            </li>
          ))}
        </ol>
      )}
    </ConsoleSection>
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
          {g.author ? <MemberName member={g.author} /> : <span>a removed member</span>}
          {g.author ? (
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
                  <span className="min-w-0 text-ink-3">{f.flagger ? <MemberName member={f.flagger} /> : "a removed member"}</span>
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
