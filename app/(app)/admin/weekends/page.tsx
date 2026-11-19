import type { Metadata } from "next";
import { requireAdministrator } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listWeekends } from "@/lib/agents/weekends";
import { phaseOf, PHASE_LABEL } from "@/lib/agents/weekend-rules";
import { ConsoleSection } from "@/components/admin/section";
import { DeleteWeekendButton, WeekendForm } from "@/components/admin/weekend-form";

export const metadata: Metadata = { title: "Weekends" };

const stamp = (d: Date) => d.toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: false, timeZone: "UTC" });

export default async function AdminWeekendsPage() {
  await requireAdministrator();
  const db = await getDb();
  const now = new Date();
  const [upcoming, past] = await Promise.all([listWeekends(db, { past: false, limit: 20 }, now), listWeekends(db, { past: true, limit: 10 }, now)]);

  return (
    <>
      <ConsoleSection title="Schedule a weekend" description="One theme at a time. Building runs between the first two times and voting between the last two. When voting ends, the top three teams get extra usage from the reserve, up to the monthly cap.">
        <WeekendForm />
      </ConsoleSection>
      <ConsoleSection title="Scheduled and recent" description="Listed times are UTC; the form above uses your own time zone. A weekend that members have joined stays on record.">
        {upcoming.length + past.length === 0 ? (
          <p className="px-4 text-[14px] text-ink-3 sm:px-6">Nothing scheduled yet.</p>
        ) : (
          <ul className="divide-y divide-rule border-y border-rule">
            {[...upcoming, ...past].map((w) => (
              <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
                <div className="grid min-w-0 gap-0.5">
                  <span className="text-[15px] font-medium text-ink">{w.theme}</span>
                  <span className="type-meta">
                    {PHASE_LABEL[phaseOf(w, now)]}, {stamp(w.startsAt)} to {stamp(w.endsAt)}, voting to {stamp(w.votingEndsAt)}
                    {w.rewardedAt ? ", rewards given" : ""}
                  </span>
                </div>
                {phaseOf(w, now) === "upcoming" ? <DeleteWeekendButton weekendId={w.id} /> : null}
              </li>
            ))}
          </ul>
        )}
      </ConsoleSection>
    </>
  );
}
