"use client";

import { useId, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MemberName } from "@/components/member/member-name";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { joinWeekendAction, leaveWeekendAction, startRoomAction, submitEntryAction, withdrawEntryAction } from "@/app/actions/weekends";
import { ROOM_MAX_MEMBERS, ROOM_NAME_MAX_CHARS, type WeekendPhase } from "@/lib/agents/weekend-rules";

type Person = { id: string; handle: string; legalName: string; verified: boolean };
export type RoomOption = { id: string; name: string; members: Person[]; full: boolean };

/**
 * What a member can do in the current weekend: join alone, start or join a team room, enter one of their projects, step
 * out. Every action calls the server, which checks the phase again, so a page left open past a deadline just says no.
 */
export function WeekendActions({
  weekendId,
  phase,
  mine,
  rooms,
  projects,
}: {
  weekendId: string;
  phase: WeekendPhase;
  mine: { roomId: string | null; entryId: string | null } | null;
  rooms: RoomOption[];
  projects: { id: string; title: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [roomName, setRoomName] = useState("");
  const [picked, setPicked] = useState("");
  const project = projects.some((p) => p.id === picked) ? picked : (projects[0]?.id ?? "");
  const nameId = useId();
  const projectId = useId();
  const joinable = phase === "upcoming" || phase === "building";

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) =>
    start(async () => {
      const result = await fn();
      if (!result.ok) return void toast.error(result.error);
      if (done) toast.success(done);
      router.refresh();
    });

  if (phase === "voting") {
    return <p className="max-w-[60ch] text-[15px] leading-relaxed text-ink-2">Building is over. Open an entry below and give it a Signal if it earned one. Counts show when voting closes, and your own team&rsquo;s Signals do not count.</p>;
  }
  if (phase === "closed") return null;

  const myRoom = mine?.roomId ? rooms.find((r) => r.id === mine.roomId) : null;

  if (mine) {
    return (
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[15px] text-ink">
            {myRoom ? (
              <>
                You are in the room <span className="font-medium">{myRoom.name}</span>.{" "}
                {myRoom.members.length === 1 ? "Nobody else has joined yet." : "With " + (myRoom.members.length - 1) + (myRoom.members.length === 2 ? " other member." : " other members.")}
              </>
            ) : (
              "You are building alone."
            )}
          </p>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => run(() => leaveWeekendAction(weekendId))} data-haptic="tap">
            Leave the weekend
          </Button>
        </div>
        {myRoom && myRoom.members.length > 1 ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[14px]">
            {myRoom.members.map((m) => (
              <li key={m.id}>
                <MemberName member={m} />
              </li>
            ))}
          </ul>
        ) : null}

        {phase === "building" ? (
          mine.entryId ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rule p-4">
              <p className="text-[14px] text-ink-2">
                {myRoom ? "Your room has entered" : "You have entered"}{" "}
                <Link href={"/e/" + mine.entryId} className="text-ink underline underline-offset-2">
                  a project
                </Link>
                . You can swap it for another until building ends.
              </p>
              <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => run(() => withdrawEntryAction(weekendId), "Entry withdrawn")} data-haptic="tap">
                Withdraw
              </Button>
            </div>
          ) : null
        ) : null}

        {phase === "building" ? (
          projects.length > 0 ? (
            <form
              className="grid max-w-md gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (project) run(() => submitEntryAction({ weekendId, entryId: project }), "Entered");
              }}
            >
              <Field label={mine.entryId ? "Swap in another project" : "Enter a project"} htmlFor={projectId} hint="Projects you posted since building started.">
                <Select id={projectId} value={project} onChange={(e) => setPicked(e.target.value)}>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button type="submit" variant="signal" className="w-fit" disabled={pending || !project} data-haptic="tap">
                {mine.entryId ? "Swap entry" : "Enter it"}
              </Button>
            </form>
          ) : mine.entryId ? null : (
            <p className="max-w-[60ch] text-[14px] leading-relaxed text-ink-3">
              Nothing to enter yet. Build something with <Link href="/build" className="underline underline-offset-2 hover:text-ink">Ship It</Link>, publish it as a project, then come back and enter it.
            </p>
          )
        ) : (
          <p className="max-w-[60ch] text-[14px] leading-relaxed text-ink-3">Building has not started. You can enter a project once it does.</p>
        )}
      </div>
    );
  }

  if (!joinable) return null;
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="signal" disabled={pending} onClick={() => run(() => joinWeekendAction({ weekendId }), "You are in")} data-haptic="tap">
          Join alone
        </Button>
        <p className="type-meta">Or start a team room of up to {ROOM_MAX_MEMBERS}, or join one below.</p>
      </div>

      <form
        className="grid max-w-md gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (roomName.trim()) run(() => startRoomAction({ weekendId, name: roomName }), "Room started");
        }}
      >
        <Field label="Start a team room" htmlFor={nameId} hint="Name it. Members join from this list, and the room enters one project together.">
          <Input id={nameId} value={roomName} maxLength={ROOM_NAME_MAX_CHARS} onChange={(e) => setRoomName(e.target.value)} placeholder="Robotics team" />
        </Field>
        <Button type="submit" variant="outline" className="w-fit" disabled={pending || !roomName.trim()} data-haptic="tap">
          Start the room
        </Button>
      </form>

      {rooms.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="text-[14px] font-medium text-ink">Rooms to join</h3>
          <ul className="divide-y divide-rule overflow-hidden rounded-md border border-rule">
            {rooms.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="grid min-w-0 gap-0.5">
                  <span className="text-[14px] font-medium text-ink">{r.name}</span>
                  <span className="flex flex-wrap gap-x-3 text-[13px] text-ink-2">
                    {r.members.map((m) => (
                      <MemberName key={m.id} member={m} />
                    ))}
                  </span>
                </div>
                <Button type="button" variant="outline" size="sm" disabled={pending || r.full} onClick={() => run(() => joinWeekendAction({ weekendId, roomId: r.id }), "You are in")} data-haptic="tap">
                  {r.full ? "Full" : "Join"}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
