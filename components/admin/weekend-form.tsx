"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createWeekendAction, deleteWeekendAction } from "@/app/actions/weekends";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { BRIEF_MAX_CHARS, THEME_MAX_CHARS } from "@/lib/agents/weekend-rules";

/** Local date and time as a value for a datetime-local input, the next full hour plus an offset in hours. */
function inHours(hours: number): string {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + hours);
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":00";
}

export function WeekendForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [theme, setTheme] = useState("");
  const [brief, setBrief] = useState("");
  const [startsAt, setStartsAt] = useState(() => inHours(24));
  const [endsAt, setEndsAt] = useState(() => inHours(24 + 48));
  const [votingEndsAt, setVotingEndsAt] = useState(() => inHours(24 + 48 + 48));
  const ids = [useId(), useId(), useId(), useId(), useId()];

  const iso = (local: string) => (local ? new Date(local).toISOString() : "");

  return (
    <form
      className="grid max-w-2xl gap-5 px-4 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const result = await createWeekendAction({ theme, brief, startsAt: iso(startsAt), endsAt: iso(endsAt), votingEndsAt: iso(votingEndsAt) });
          if (!result.ok) return void toast.error(result.error);
          toast.success("Weekend scheduled");
          setTheme("");
          setBrief("");
          router.refresh();
        });
      }}
    >
      <Field label="Theme" htmlFor={ids[0]} hint="A few words members can build around.">
        <Input id={ids[0]} value={theme} maxLength={THEME_MAX_CHARS} onChange={(e) => setTheme(e.target.value)} required />
      </Field>
      <Field label="Brief" htmlFor={ids[1]} hint="What counts, what does not, and one thing to try.">
        <Textarea id={ids[1]} value={brief} maxLength={BRIEF_MAX_CHARS} onChange={(e) => setBrief(e.target.value)} required />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Building starts" htmlFor={ids[2]} hint="In your own time zone.">
          <Input id={ids[2]} type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required />
        </Field>
        <Field label="Building ends" htmlFor={ids[3]}>
          <Input id={ids[3]} type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} required />
        </Field>
        <Field label="Voting ends" htmlFor={ids[4]} hint="At most 7 days later.">
          <Input id={ids[4]} type="datetime-local" value={votingEndsAt} onChange={(e) => setVotingEndsAt(e.target.value)} required />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="signal" disabled={pending || !theme.trim() || !brief.trim()} data-haptic="tap">
          Schedule the weekend
        </Button>
      </div>
    </form>
  );
}

export function DeleteWeekendButton({ weekendId }: { weekendId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const result = await deleteWeekendAction(weekendId);
          if (!result.ok) return void toast.error(result.error);
          router.refresh();
        })
      }
      data-haptic="tap"
    >
      Remove
    </Button>
  );
}
