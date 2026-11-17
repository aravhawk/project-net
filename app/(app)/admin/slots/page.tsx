import type { Metadata } from "next";
import { requireAdministrator } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listSlotGrants } from "@/lib/admin/members";
import { relativeTime } from "@/lib/format";
import { ConsoleSection } from "@/components/admin/section";
import { SlotGrantForm } from "@/components/admin/slot-grant-form";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Invite slots" };

export default async function SlotsPage() {
  await requireAdministrator();
  const grants = await listSlotGrants(await getDb(), 30);

  return (
    <>
      <ConsoleSection title="Give or take slots" description="Every change needs a reason.">
        <SlotGrantForm />
      </ConsoleSection>

      <ConsoleSection title="Recent changes">
        {grants.length === 0 ? (
          <p className="px-4 text-[15px] text-ink-3 sm:px-6">No slots have been changed yet.</p>
        ) : (
          <ol className="divide-y divide-rule border-y border-rule">
            {grants.map((g) => (
              <li key={g.id} className="grid gap-x-6 gap-y-0.5 px-4 py-3 sm:grid-cols-[4.5rem_minmax(0,1fr)_9rem] sm:items-baseline sm:px-6">
                <p className="font-mono text-[15px] tabular-nums text-ink">
                  <span className="sr-only">{g.delta > 0 ? "Gave " : "Took "}</span>
                  {g.delta > 0 ? `+${g.delta}` : g.delta}
                </p>
                <div className="min-w-0 text-[15px]">
                  <p className="text-ink">
                    {g.member ? g.member.legalName : "A removed member"}
                    {g.member?.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
                    {g.member ? <span className="text-ink-3"> @{g.member.handle}</span> : null}
                  </p>
                  <p className="max-w-[62ch] text-[14px] leading-snug text-ink-2">{g.reason}</p>
                </div>
                <p className="type-meta sm:text-right">
                  {relativeTime(g.createdAt)}
                  <span className="block">
                    {g.grantedBy ? `by ${g.grantedBy.legalName}` : "by the system"}
                    {g.grantedBy?.verified ? <VerifiedMark className="ml-1 inline-block align-text-bottom" /> : null}
                  </span>
                </p>
              </li>
            ))}
          </ol>
        )}
      </ConsoleSection>
    </>
  );
}
