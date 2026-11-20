import type { Metadata } from "next";
import Link from "next/link";
import { WeekendActions } from "@/components/agents/weekend-actions";
import { WeekendCountdown } from "@/components/agents/weekend-countdown";
import { MemberName } from "@/components/member/member-name";
import { EmptyState, Page, PageHeader } from "@/components/shell/page";
import { agentsMode } from "@/lib/agents/env";
import { currentWeekend, enterableProjects, loadArchive, loadWeekend } from "@/lib/agents/weekends";
import { PHASE_LABEL, nextBoundary, ordinal } from "@/lib/agents/weekend-rules";
import { isAdministrator, isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";

export const metadata: Metadata = { title: "Build Weekends" };

const day = (d: Date) => d.toLocaleDateString("en", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export default async function WeekendsPage() {
  const viewer = await requireActiveMember();
  if (agentsMode() === "off") {
    return (
      <Page>
        <PageHeader title="Build Weekends" />
        <EmptyState title="Build Weekends are not available yet" body="A theme, a weekend to build in, and a vote with the Signal. They are not switched on here yet." />
      </Page>
    );
  }

  const db = await getDb();
  const now = new Date();
  const feedViewer = { id: viewer.id, staff: isStaff(viewer) };
  const current = await currentWeekend(db, now);
  const view = current ? await loadWeekend(db, current.id, feedViewer, now) : null;
  const projects = view?.mine && view.phase === "building" ? await enterableProjects(db, viewer.id, view.weekend) : [];
  const archive = await loadArchive(db, feedViewer, 10, now);
  const boundary = view ? nextBoundary(view.weekend, now) : null;

  return (
    <Page wide>
      <PageHeader title="Build Weekends" description="A theme, a window to build in, and then a vote with the Signal. Build alone or in a team room. The top three teams get extra usage for the month." />
      <div className="grid gap-12 px-4 sm:px-6">
        {view ? (
          <section aria-labelledby="current-heading" className="grid gap-6">
            <div className="grid gap-3">
              <p className="type-meta">{PHASE_LABEL[view.phase]}</p>
              <h2 id="current-heading" className="type-display text-[1.75rem] leading-tight text-ink md:text-[2.25rem]">
                {view.weekend.theme}
              </h2>
              <p className="max-w-[62ch] text-[15px] leading-relaxed text-ink-2">{view.weekend.brief}</p>
              {boundary ? <WeekendCountdown label={boundary.label} at={boundary.at.toISOString()} /> : null}
            </div>

            <WeekendActions
              weekendId={view.weekend.id}
              phase={view.phase}
              mine={view.mine}
              rooms={view.rooms}
              projects={projects.filter((p) => p.id !== view.mine?.entryId).map((p) => ({ id: p.id, title: p.title ?? "Untitled" }))}
            />

            <div className="grid gap-3">
              <h3 className="text-[15px] font-medium text-ink">
                Entries so far <span className="type-meta ml-1">{view.entries.length}</span>
              </h3>
              {view.entries.length === 0 ? (
                <p className="text-[14px] text-ink-3">
                  {view.phase === "upcoming" ? "Entries open when building starts." : "Nothing has been entered yet."} {view.soloCount + view.rooms.length > 0 ? "Members taking part: " + (view.soloCount + view.rooms.reduce((n, r) => n + r.members.length, 0)) + "." : ""}
                </p>
              ) : (
                <ul className="divide-y divide-rule border-y border-rule">
                  {view.entries.map((e) => (
                    <li key={e.entryId} className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline sm:gap-6">
                      <div className="grid min-w-0 gap-0.5">
                        <Link href={"/e/" + e.entryId} className="truncate text-[15px] font-medium text-ink hover:underline underline-offset-2">
                          {e.title ?? "Untitled"}
                        </Link>
                        {e.summary ? <span className="line-clamp-1 text-[13px] text-ink-2">{e.summary}</span> : null}
                        <span className="flex flex-wrap gap-x-3 text-[13px] text-ink-2">
                          {e.room ? <span className="text-ink-3">{e.room.name}</span> : null}
                          {e.team.map((m) => (
                            <MemberName key={m.id} member={m} />
                          ))}
                        </span>
                      </div>
                      {e.signals !== null ? (
                        <span className="type-meta whitespace-nowrap">
                          {e.rank ? ordinal(e.rank) + ", " : ""}
                          {e.signals} {e.signals === 1 ? "Signal" : "Signals"}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        ) : (
          <EmptyState
            title="No weekend is scheduled"
            body={isAdministrator(viewer) ? "Schedule one under Admin, Weekends." : "The next theme is announced here. Check back soon."}
          />
        )}

        <section aria-labelledby="past-heading" className="grid gap-3">
          <h2 id="past-heading" className="type-display text-[1.375rem] leading-tight text-ink">
            Past weekends
          </h2>
          {archive.length === 0 ? (
            <p className="text-[14px] text-ink-3">No weekend has finished yet.</p>
          ) : (
            <ul className="divide-y divide-rule border-y border-rule">
              {archive.map(({ weekend, winners }) => (
                <li key={weekend.id} className="grid gap-2 py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <span className="text-[15px] font-medium text-ink">{weekend.theme}</span>
                    <span className="type-meta">{day(weekend.startsAt)}</span>
                  </div>
                  {winners.length === 0 ? (
                    <p className="text-[13px] text-ink-3">{weekend.rewardedAt ? "No winners to show for this weekend." : "Results are being counted."}</p>
                  ) : (
                    <ol className="grid gap-1">
                      {winners.map((w) => (
                        <li key={w.rank} className="flex flex-wrap items-baseline gap-x-3 text-[14px]">
                          <span className="type-meta w-14">{ordinal(w.rank)}</span>
                          <Link href={"/e/" + w.entryId} className="text-ink underline-offset-2 hover:underline">
                            {w.title ?? "A project"}
                          </Link>
                          <span className="flex flex-wrap gap-x-3 text-ink-2">
                            {w.team.map((m) => (
                              <MemberName key={m.id} member={m} />
                            ))}
                          </span>
                          <span className="type-meta">{w.signals} {w.signals === 1 ? "Signal" : "Signals"}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Page>
  );
}
