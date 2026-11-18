"use client";

import { Textarea } from "@/components/ui/field";
import { cn } from "@/lib/utils";

export const REPORT_DETAIL_MAX = 500; // mirrors FLAG_DETAIL_MAX in lib/moderation/flags.ts (server-only module)

type Option = { value: string; label: string; description: string };

/**
 * The reason list and optional note shared by the flag dialog (entries and comments) and the report dialog (members),
 * so both read and behave the same. Controlled: the dialog owns the state and the submit.
 */
export function ReasonFields<T extends string>({
  uid,
  options,
  reason,
  onReason,
  detail,
  onDetail,
  legend,
  error,
}: {
  uid: string;
  options: readonly (Option & { value: T })[];
  reason: T | null;
  onReason: (value: T) => void;
  detail: string;
  onDetail: (value: string) => void;
  legend: string;
  error: string | null;
}) {
  return (
    <>
      <fieldset className="grid gap-0.5" aria-describedby={error ? `${uid}-error` : undefined}>
        <legend className="mb-1.5 text-sm font-medium text-ink">{legend}</legend>
        {options.map((o) => {
          const id = `${uid}-${o.value}`;
          const checked = reason === o.value;
          return (
            <label
              key={o.value}
              htmlFor={id}
              className={cn(
                "flex min-h-11 cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors",
                checked ? "border-signal bg-signal-wash" : "border-transparent hover:bg-paper-2",
                "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-signal/40",
              )}
            >
              <input
                id={id}
                type="radio"
                name={`${uid}-reason`}
                value={o.value}
                checked={checked}
                onChange={() => onReason(o.value)}
                data-haptic="selection"
                className="mt-1 size-4 shrink-0 accent-signal"
              />
              <span className="grid gap-0.5">
                <span className="text-[15px] font-medium leading-snug text-ink">{o.label}</span>
                <span className="text-[13px] leading-snug text-ink-2">{o.description}</span>
              </span>
            </label>
          );
        })}
      </fieldset>

      <div className="grid gap-1.5">
        <label htmlFor={`${uid}-detail`} className="flex items-baseline justify-between text-sm font-medium text-ink">
          <span>Anything a moderator should know</span>
          <span className="text-xs font-normal text-ink-3">Optional</span>
        </label>
        <Textarea
          id={`${uid}-detail`}
          value={detail}
          maxLength={REPORT_DETAIL_MAX}
          rows={3}
          onChange={(e) => onDetail(e.target.value)}
          className="min-h-20 resize-y"
        />
        <p className="text-right font-mono text-xs text-ink-3 tabular-nums">
          {detail.length} / {REPORT_DETAIL_MAX}
        </p>
      </div>

      {error ? (
        <p id={`${uid}-error`} role="alert" className="text-[13px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}
