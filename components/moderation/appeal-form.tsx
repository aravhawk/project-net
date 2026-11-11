"use client";

import { useId, useState, useTransition } from "react";
import { SpinnerGapIcon } from "@phosphor-icons/react";
import { submitAppealAction } from "@/app/actions/moderation";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";

const MAX = 2000; // mirrors APPEAL_MAX in lib/moderation/appeals.ts (server-only module)
const MIN = 10;

/**
 * The appeal form on the suspended page. Plain and unhurried: one text box, a counter, one button. The server decides
 * whether another appeal is allowed; its message is shown as is.
 */
export function AppealForm() {
  const uid = useId();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (body.trim().length < MIN) {
      setError("Tell us a little more, at least a sentence.");
      return;
    }
    setError(null);
    start(async () => {
      const res = await submitAppealAction(body);
      if (!res.ok) setError(res.error);
      // On success the page re-renders with the appeal listed as waiting.
    });
  }

  const left = MAX - body.length;
  return (
    <form onSubmit={submit} noValidate className="grid gap-3">
      <div className="grid gap-1.5">
        <label htmlFor={`${uid}-body`} className="text-sm font-medium text-ink">
          Your appeal
        </label>
        <Textarea
          id={`${uid}-body`}
          value={body}
          maxLength={MAX}
          rows={7}
          onChange={(e) => {
            setBody(e.target.value);
            setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${uid}-hint${error ? ` ${uid}-error` : ""}`}
          className="min-h-44 resize-y"
        />
        <div className="flex items-baseline justify-between gap-4">
          <p id={`${uid}-hint`} className="text-[13px] leading-snug text-ink-3">
            Say what happened from your side and what you would do differently. A moderator will read it.
          </p>
          <p className={`shrink-0 font-mono text-xs tabular-nums ${left < 100 ? "text-ink-2" : "text-ink-3"}`}>
            {body.length} / {MAX.toLocaleString("en")}
          </p>
        </div>
      </div>
      {error ? (
        <p id={`${uid}-error`} role="alert" className="text-[13px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="signal" disabled={pending}>
          {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
          {pending ? "Sending" : "Send appeal"}
        </Button>
      </div>
    </form>
  );
}
