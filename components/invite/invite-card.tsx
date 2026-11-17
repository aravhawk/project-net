import Link from "next/link";
import type { MyInvite } from "@/lib/invites/queries";
import { cn } from "@/lib/utils";
import { VerifiedMark } from "@/components/member/verified-mark";

/** "Nov 30", or "Jan 4, 2027" when the year is not this year. Short, so it fits beside the code in a narrow card. */
function shortDate(date: Date) {
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("en", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

/**
 * One of the member's own invitations, as a compact card for the Invitations page: the code, when it expires, who it is
 * for, and the actions. It leaves out what the member already knows on their own page (who is inviting, their member
 * number), which is why the full `Ticket` is kept for the join page, where the invitee needs it.
 *
 * Lay cards out in a grid (`InviteGrid`), so two or three sit side by side when there is room. Server-safe: the
 * actions (copy, cancel) are passed in as client components.
 */
export function InviteCard({ invite, actions }: { invite: MyInvite; actions?: React.ReactNode }) {
  const accepted = invite.status === "redeemed";

  return (
    <article className="flex h-full flex-col gap-3 rounded-md border border-rule-strong bg-card p-4" data-status={invite.status}>
      {/* The code never breaks across lines; when the date does not fit beside it, the date drops to its own line. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p
          className={cn(
            "font-mono text-[1.0625rem] leading-tight tracking-[0.04em] whitespace-nowrap text-ink",
            accepted && "text-ink-3 line-through decoration-1",
          )}
        >
          {invite.code}
        </p>
        <p className="type-meta whitespace-nowrap">{accepted ? "Accepted" : `Expires ${shortDate(invite.expiresAt)}`}</p>
      </div>

      <div className="grid gap-0.5 text-[14px] leading-snug text-ink-2">
        {accepted && invite.redeemedBy ? (
          <p className="truncate">
            By{" "}
            <Link href={`/u/${invite.redeemedBy.handle}`} className="text-ink underline underline-offset-4">
              {invite.redeemedBy.legalName}
            </Link>
            {invite.redeemedBy.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
          </p>
        ) : null}
        {invite.boundEmail ? (
          <p className="truncate" title={invite.boundEmail}>
            For {invite.boundEmail}
          </p>
        ) : null}
        {invite.note ? (
          <p className="truncate" title={invite.note}>
            Note: {invite.note}
          </p>
        ) : null}
        <p className="type-meta">{accepted && invite.redeemedAt ? `Accepted ${shortDate(invite.redeemedAt)}` : `Created ${shortDate(invite.createdAt)}`}</p>
      </div>

      {actions ? <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-rule pt-3">{actions}</div> : null}
    </article>
  );
}

/** The cards' grid: one column on a phone, then as many as fit (two beside the page's side rail, three on a wide page). */
export function InviteGrid({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <ul aria-label={label} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3 p-0">
      {children}
    </ul>
  );
}
