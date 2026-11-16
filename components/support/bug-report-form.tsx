"use client";

import { useId, useState, useTransition } from "react";
import { CheckCircleIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { reportBugAction } from "@/app/actions/support";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { haptic } from "@/lib/haptics";
import { BUG_DETAILS_MAX, BUG_DETAILS_MIN, BUG_SUMMARY_MAX, BUG_SUMMARY_MIN, BUG_WHERE_MAX } from "@/lib/support/limits";

type Errors = { summary?: string; details?: string; form?: string };

/** The bug report form. Plain fields, inline errors under each, one primary button, and a calm confirmation. */
export function BugReportForm({ initial }: { initial?: { summary: string; details: string; where: string } | null }) {
  const uid = useId();
  const [summary, setSummary] = useState(initial?.summary ?? "");
  const [details, setDetails] = useState(initial?.details ?? "");
  const [where, setWhere] = useState(initial?.where ?? "");
  const [errors, setErrors] = useState<Errors>({});
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    const next: Errors = {};
    if (summary.trim().length < BUG_SUMMARY_MIN) next.summary = "Give the problem a short title.";
    if (details.trim().length < BUG_DETAILS_MIN) next.details = "Tell us a little more about what happened.";
    setErrors(next);
    if (next.summary || next.details) {
      haptic("error");
      return;
    }
    start(async () => {
      const res = await reportBugAction({ summary, details, where });
      if (res.ok) {
        haptic("success");
        setSent(true);
        return;
      }
      haptic("error");
      setErrors({ form: res.error });
    });
  }

  function reset() {
    setSummary("");
    setDetails("");
    setWhere("");
    setErrors({});
    setSent(false);
  }

  if (sent) {
    return (
      <div role="status" className="grid max-w-[44rem] justify-items-start gap-4 border-y border-rule py-8">
        <CheckCircleIcon className="size-5 text-signal" aria-hidden />
        <div className="grid gap-1.5">
          <p className="type-display text-[1.375rem] leading-tight text-ink">Thank you, the report is sent</p>
          <p className="max-w-[46ch] text-[15px] leading-relaxed text-ink-2">
            It went to the people who run the network. We cannot reply to every report, but we read each one.
          </p>
        </div>
        <Button type="button" variant="outline" data-haptic="selection" onClick={reset}>
          Report another
        </Button>
      </div>
    );
  }

  const summaryId = `${uid}-summary`;
  const detailsId = `${uid}-details`;
  const whereId = `${uid}-where`;
  return (
    <form onSubmit={submit} noValidate className="grid max-w-[44rem] gap-6">
      <Field label="What went wrong, in a line" htmlFor={summaryId} error={errors.summary}>
        <Input
          id={summaryId}
          value={summary}
          maxLength={BUG_SUMMARY_MAX}
          autoComplete="off"
          onChange={(e) => {
            setSummary(e.target.value);
            setErrors((x) => ({ ...x, summary: undefined, form: undefined }));
          }}
          aria-invalid={errors.summary ? true : undefined}
          aria-describedby={errors.summary ? `${summaryId}-error` : undefined}
        />
      </Field>

      <Field
        label="What happened"
        htmlFor={detailsId}
        hint="What you did, what you expected, and what happened instead. Anything that helps us repeat it."
        error={errors.details}
      >
        <Textarea
          id={detailsId}
          value={details}
          maxLength={BUG_DETAILS_MAX}
          rows={8}
          onChange={(e) => {
            setDetails(e.target.value);
            setErrors((x) => ({ ...x, details: undefined, form: undefined }));
          }}
          aria-invalid={errors.details ? true : undefined}
          aria-describedby={`${detailsId}-hint${errors.details ? ` ${detailsId}-error` : ""}`}
          className="min-h-44 resize-y"
        />
        <p className="text-right font-mono text-xs tabular-nums text-ink-3">
          {details.length.toLocaleString("en")} / {BUG_DETAILS_MAX.toLocaleString("en")}
        </p>
      </Field>

      <Field
        label="Where did it happen"
        htmlFor={whereId}
        hint="A page address or the name of the screen. We also save your browser and device type with the report."
        optional
      >
        <Input
          id={whereId}
          value={where}
          maxLength={BUG_WHERE_MAX}
          autoComplete="off"
          onChange={(e) => setWhere(e.target.value)}
          aria-describedby={`${whereId}-hint`}
        />
      </Field>

      {errors.form ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {errors.form}
        </p>
      ) : null}

      <div>
        <Button type="submit" variant="signal" disabled={pending}>
          {pending ? <SpinnerGapIcon className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
          {pending ? "Sending" : "Send report"}
        </Button>
      </div>
    </form>
  );
}
