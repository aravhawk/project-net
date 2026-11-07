"use client";

import { useState, useTransition } from "react";
import { ArrowRightIcon, CheckIcon, CircleNotchIcon } from "@phosphor-icons/react";
import { completeOnboardingAction } from "@/app/actions/onboarding";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type SpaceChoice = { id: string; name: string; description: string };

/** Onboarding step 3: pick spaces to join, then finish. Real checkboxes, styled as hairline rows. */
export function SpacesStep({ spaces }: { spaces: SpaceChoice[] }) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  function finish() {
    setError(null);
    start(async () => {
      const res = await completeOnboardingAction([...chosen]);
      // On success the action redirects, so a returned value is always a failure.
      if (res && !res.ok) setError(res.error);
    });
  }

  const label = pending
    ? "Finishing"
    : chosen.size === 0
      ? "Finish without joining a space"
      : `Join ${chosen.size} ${chosen.size === 1 ? "space" : "spaces"} and finish`;

  return (
    <div className="grid gap-7">
      {spaces.length > 0 ? (
        <fieldset>
          <legend className="sr-only">Spaces to join</legend>
          <ul className="m-0 grid list-none divide-y divide-rule border-y border-rule p-0">
            {spaces.map((space) => {
              const on = chosen.has(space.id);
              return (
                <li key={space.id}>
                  <label
                    className={cn(
                      "flex cursor-pointer items-start gap-4 px-1 py-4 transition-colors hover:bg-paper-2/60 sm:px-3",
                      on && "bg-signal-wash/50",
                    )}
                  >
                    <input type="checkbox" checked={on} onChange={() => toggle(space.id)} className="peer sr-only" />
                    <span
                      aria-hidden
                      className={cn(
                        "mt-0.5 grid size-5 shrink-0 place-items-center rounded-[3px] border transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-signal",
                        on ? "border-signal bg-signal text-signal-ink" : "border-rule-strong bg-card",
                      )}
                    >
                      {on ? <CheckIcon weight="bold" className="size-3.5" /> : null}
                    </span>
                    <span className="grid min-w-0 gap-0.5">
                      <span className="text-[15px] font-medium text-ink">{space.name}</span>
                      {space.description ? <span className="text-[14px] leading-relaxed text-ink-2">{space.description}</span> : null}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : (
        <p className="border-y border-rule py-5 text-[15px] leading-relaxed text-ink-2">
          No spaces have been created yet. The founders add them, and you will find them under Spaces once they do.
        </p>
      )}

      {error ? (
        <p role="alert" className="text-[13px] leading-snug text-danger">
          {error}
        </p>
      ) : null}

      <Button type="button" variant="signal" size="lg" onClick={finish} disabled={pending} aria-busy={pending} className="h-12 w-full sm:w-auto sm:self-start sm:px-6">
        {pending ? <CircleNotchIcon aria-hidden className="animate-spin" /> : null}
        {label}
        {pending ? null : <ArrowRightIcon aria-hidden />}
      </Button>
    </div>
  );
}
