"use client";

import { useEffect, useState } from "react";
import { CheckIcon, CircleNotchIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { checkHandleAction, type HandleCheck } from "@/app/actions/onboarding";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/utils";

const FORMAT = /^[a-z0-9_]{3,24}$/;

/**
 * Handle input with a live availability check (screened and compared with existing members on the server).
 * The check is advisory: the form action decides again on submit.
 */
export function HandleField({
  id,
  name = "handle",
  defaultValue = "",
  label = "Handle",
  hint = "3 to 24 lowercase letters, numbers or underscores. Your real name is always shown beside it.",
  error,
  disabled,
}: {
  id: string;
  name?: string;
  defaultValue?: string;
  label?: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(defaultValue);
  // The last server answer, tagged with the value it was for so a late reply for an older value is ignored.
  const [remote, setRemote] = useState<{ value: string; result: HandleCheck } | null>(null);

  // Nothing to check for an empty field or the handle the field started with (settings).
  const idle = !value || (Boolean(defaultValue) && value === defaultValue);
  const formatOk = FORMAT.test(value);

  useEffect(() => {
    if (idle || !formatOk) return;
    const timer = window.setTimeout(async () => {
      try {
        setRemote({ value, result: await checkHandleAction(value) });
      } catch {
        setRemote({ value, result: { state: "limited", message: "Couldn’t check just now. You can still continue and we will check again." } });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [value, idle, formatOk]);

  const checking = !idle && formatOk && remote?.value !== value;
  const status: HandleCheck | null = idle
    ? null
    : !formatOk
      ? { state: "invalid", message: value.length < 3 ? "Use at least 3 characters." : "Use 3 to 24 lowercase letters, numbers or underscores." }
      : remote?.value === value
        ? remote.result
        : null;
  const bad = status?.state === "invalid" || status?.state === "taken";
  const good = status?.state === "ok" || status?.state === "own";
  const statusId = `${id}-status`;

  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <div className="relative">
        <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-[15px] text-ink-3">
          @
        </span>
        <Input
          id={id}
          name={name}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24))}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={24}
          aria-invalid={error || bad ? true : undefined}
          aria-describedby={`${id}-hint ${statusId}${error ? ` ${id}-error` : ""}`}
          className="pl-7 font-mono text-[15px]"
        />
      </div>
      {/* The hint and the live status share one cell: the status covers the hint, so nothing shifts while typing. */}
      <div className="grid text-[13px] leading-snug">
        <p id={`${id}-hint`} className={cn("col-start-1 row-start-1 text-ink-3", (checking || status?.message) && "invisible")}>
          {hint}
        </p>
        <p id={statusId} aria-live="polite" className="col-start-1 row-start-1">
          {checking ? (
            <span className="inline-flex items-center gap-1.5 text-ink-3">
              <CircleNotchIcon aria-hidden className="size-3.5 animate-spin" /> Checking
            </span>
          ) : status && status.message ? (
            <span className={cn("inline-flex items-center gap-1.5", good ? "text-ink-2" : bad ? "text-danger" : "text-ink-3")}>
              {good ? <CheckIcon aria-hidden weight="bold" className="size-3.5 shrink-0 text-signal" /> : bad ? <WarningCircleIcon aria-hidden className="size-3.5 shrink-0" /> : null}
              {status.message}
            </span>
          ) : null}
        </p>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[13px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
