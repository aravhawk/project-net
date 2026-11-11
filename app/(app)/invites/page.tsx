import type { Metadata } from "next";
import Link from "next/link";
import { TicketIcon } from "@phosphor-icons/react/dist/ssr";
import { InviteIssueForm } from "@/components/invite/invite-issue-form";
import { CopyInviteLink, RevokeInvite } from "@/components/invite/invite-actions";
import { StubRow } from "@/components/invite/stub-row";
import { Ticket } from "@/components/invite/ticket";
import { EmptyState, Page, PageHeader, RailSection } from "@/components/shell/page";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { APP_URL, INVITE_DAILY_LIMIT, INVITE_TTL_DAYS_BOUND, INVITE_TTL_DAYS_OPEN } from "@/lib/env";
import { longDate, memberNo, plural } from "@/lib/format";
import { inviteUrl } from "@/lib/invites/email";
import { listInvitees, listMyInvites, type MyInvite } from "@/lib/invites/queries";
import { getSlotSummary } from "@/lib/invites/slots";
import { loadMemberRef } from "@/lib/members/refs";

export const metadata: Metadata = { title: "Invitations" };

export default async function InvitesPage() {
  const viewer = await requireActiveMember();
  const db = await getDb();
  const [slots, mine, invitees, inviter] = await Promise.all([
    getSlotSummary(db, viewer.id),
    listMyInvites(db, viewer.id),
    listInvitees(db, viewer.id),
    viewer.invitedById ? loadMemberRef(db, viewer.invitedById) : Promise.resolve(null),
  ]);

  const waiting = mine.filter((i) => i.status === "open");
  const past = mine.filter((i) => i.status !== "open");

  return (
    <Page
      aside={
        <>
          <RailSection title="Joined through you">
            {invitees.length === 0 ? (
              <p className="text-sm leading-relaxed text-ink-2">No one yet. When someone accepts an invitation from you, they appear here.</p>
            ) : (
              <ul className="m-0 list-none divide-y divide-rule border-y border-rule p-0">
                {invitees.map((m) => (
                  <li key={m.id} className="py-3">
                    <Link href={`/u/${m.handle}`} className="group grid gap-0.5">
                      <span className="text-[15px] font-medium text-ink group-hover:underline">{m.legalName}</span>
                      <span className="type-meta">
                        @{m.handle} · {memberNo(m.memberNo)}
                      </span>
                      <span className="type-meta">{m.settingUp ? "Setting up" : `Joined ${longDate(m.joinedAt)}`}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </RailSection>
          <RailSection title="Your lineage">
            <Lineage
              inviter={inviter}
              founding={viewer.role === "founder" && !viewer.invitedById}
              you={{ name: viewer.legalName, no: viewer.memberNo }}
              invitees={invitees.length}
            />
            <p className="text-[13px] leading-relaxed text-ink-3">
              Members see only the person who invited them and the people they invited. Founders can see the whole tree.
            </p>
          </RailSection>
        </>
      }
    >
      <PageHeader
        title="Invitations"
        description="You hold ten for as long as you are a member. Accepted invitations are used for good. A code that expires unused, or one you revoke, gives its slot back."
      />

      <section aria-labelledby="slots-title" className="px-4 pb-10 sm:px-6">
        <div className="mb-4 flex items-baseline justify-between gap-4">
          <h2 id="slots-title" className="text-sm font-semibold text-ink">
            Your invitations
          </h2>
          <p className="font-mono text-sm text-ink">
            {slots.available} <span className="text-ink-3">of {slots.cap} available</span>
          </p>
        </div>
        <StubRow accepted={slots.redeemed} waiting={slots.pending} cap={slots.cap} />
      </section>

      <section aria-labelledby="issue-title" className="border-t border-rule px-4 py-8 sm:px-6">
        <h2 id="issue-title" className="mb-5 text-sm font-semibold text-ink">
          Invite someone
        </h2>
        <InviteIssueForm available={slots.available} baseUrl={APP_URL} ttlDays={{ bound: INVITE_TTL_DAYS_BOUND, open: INVITE_TTL_DAYS_OPEN }} />
        <p className="mt-5 max-w-[56ch] text-[13px] leading-relaxed text-ink-3">
          You can issue {INVITE_DAILY_LIMIT} invitations in any 24 hours. Invite people you would vouch for: their name is listed as invited by you.
        </p>
      </section>

      <section aria-labelledby="waiting-title" className="border-t border-rule px-4 py-8 sm:px-6">
        <h2 id="waiting-title" className="mb-5 text-sm font-semibold text-ink">
          Waiting to be accepted
          <span className="ml-2 font-mono text-xs font-normal text-ink-3">{waiting.length}</span>
        </h2>
        {waiting.length === 0 ? (
          <EmptyState
            className="mx-0 sm:mx-0"
            icon={<TicketIcon />}
            title="No open invitations"
            body="Create one above. Each one is a single-use code you can send by email or share as a link."
          />
        ) : (
          <ul className="m-0 grid list-none gap-6 p-0">
            {waiting.map((invite) => (
              <li key={invite.id}>
                <InviteTicket invite={invite} inviterName={viewer.legalName} inviterNo={viewer.memberNo} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {past.length > 0 ? (
        <section aria-labelledby="past-title" className="border-t border-rule px-4 py-8 sm:px-6">
          <h2 id="past-title" className="mb-5 text-sm font-semibold text-ink">
            Accepted, expired and revoked
            <span className="ml-2 font-mono text-xs font-normal text-ink-3">{past.length}</span>
          </h2>
          <ul className="m-0 grid list-none gap-6 p-0">
            {past.map((invite) => (
              <li key={invite.id}>
                <InviteTicket invite={invite} inviterName={viewer.legalName} inviterNo={viewer.memberNo} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Page>
  );
}

function InviteTicket({ invite, inviterName, inviterNo }: { invite: MyInvite; inviterName: string; inviterNo: number }) {
  const open = invite.status === "open";
  const details: string[] = [];
  if (invite.boundEmail) details.push(`For ${invite.boundEmail}`);
  if (invite.note) details.push(`Note: ${invite.note}`);
  details.push(`Created ${longDate(invite.createdAt)}`);

  return (
    <Ticket
      variant="display"
      code={invite.code}
      inviterName={inviterName}
      inviterNo={inviterNo}
      expiresAt={invite.expiresAt}
      status={invite.status}
      actions={
        <>
          {open ? (
            <>
              <CopyInviteLink url={inviteUrl(invite.code)} code={invite.code} />
              <RevokeInvite inviteId={invite.id} code={invite.code} />
            </>
          ) : null}
          {invite.status === "redeemed" && invite.redeemedBy ? (
            <p className="basis-full text-[14px] leading-snug text-ink-2">
              Accepted by{" "}
              <Link href={`/u/${invite.redeemedBy.handle}`} className="text-ink underline underline-offset-4">
                {invite.redeemedBy.legalName}
              </Link>
              {invite.redeemedAt ? ` on ${longDate(invite.redeemedAt)}` : ""}.
            </p>
          ) : null}
          <p className="type-meta basis-full break-words">{details.join(" · ")}</p>
        </>
      }
    />
  );
}

function Lineage({
  inviter,
  founding,
  you,
  invitees,
}: {
  inviter: { handle: string; legalName: string; memberNo: number } | null;
  founding: boolean;
  you: { name: string; no: number };
  invitees: number;
}) {
  const row = "flex items-baseline gap-2.5 py-1.5 text-[15px]";
  const elbow = <span aria-hidden className="mb-1.5 size-3 shrink-0 self-center border-b border-l border-rule-strong" />;
  return (
    <ol className="m-0 grid list-none p-0" aria-label="Invitation lineage">
      <li className={row}>
        {inviter ? (
          <Link href={`/u/${inviter.handle}`} className="min-w-0 text-ink hover:underline">
            <span className="block truncate">{inviter.legalName}</span>
            <span className="type-meta">Invited you · {memberNo(inviter.memberNo)}</span>
          </Link>
        ) : founding ? (
          <span className="text-ink-2">Founding member</span>
        ) : (
          <span className="text-ink-2">Inviter unavailable</span>
        )}
      </li>
      <li className={row} style={{ paddingLeft: "1.25rem" }}>
        {elbow}
        <span className="min-w-0 font-medium text-signal">
          <span className="block truncate">{you.name}</span>
          <span className="type-meta">You · {memberNo(you.no)}</span>
        </span>
      </li>
      <li className={row} style={{ paddingLeft: "2.5rem" }}>
        {elbow}
        <span className="text-ink-2">{invitees === 0 ? "No one invited yet" : `${plural(invitees, "person", "people")} joined through you`}</span>
      </li>
    </ol>
  );
}
