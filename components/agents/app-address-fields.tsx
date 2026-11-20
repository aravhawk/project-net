"use client";

import { useEffect, useId, useState } from "react";
import { checkAppAddressAction } from "@/app/actions/agents";
import { Field, Input } from "@/components/ui/field";
import { slugify, slugProblem, SLUG_MAX_LENGTH, SLUG_PROBLEM_MESSAGES } from "@/lib/agents/app-slug";
import type { SlugAvailability } from "@/lib/agents/app-slugs";

const CHECK_DELAY_MS = 350;
const NAME_MAX_CHARS = 60;

type Checked = { slug: string; result: SlugAvailability | { state: "error"; message: string; suggestion: null } };

/**
 * The name and address of an app being built. The address follows the name (or, with no name, the first words of the request)
 * until the member edits it, and is checked against the server a moment after they stop typing, so "taken" shows before the
 * build starts. `ready` is true once the address is valid and free; the server decides again when the run is created.
 */
export function useAppAddress({ seed, defaultName = "" }: { seed: string; defaultName?: string }) {
  const [name, setName] = useState(defaultName);
  const [typed, setTyped] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const slug = typed ?? slugify(name.trim() || seed.trim().split(/\s+/).slice(0, 4).join(" "));
  const problem = slugProblem(slug);

  useEffect(() => {
    if (problem) return;
    let current = true;
    const timer = setTimeout(async () => {
      const result = await checkAppAddressAction(slug);
      if (current) setChecked({ slug, result: result.ok ? result.data : { state: "error", message: result.error, suggestion: null } });
    }, CHECK_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [slug, problem]);

  const status = problem ? { state: "invalid" as const, message: SLUG_PROBLEM_MESSAGES[problem], suggestion: null } : checked?.slug === slug ? checked.result : null;
  return { name, setName, slug, setSlug: (value: string) => setTyped(value.toLowerCase().slice(0, SLUG_MAX_LENGTH)), status, ready: status?.state === "free" };
}

export function AppAddressFields({
  address,
  format,
  disabled,
  nameLabel = "Name",
}: {
  address: ReturnType<typeof useAppAddress>;
  format: { prefix: string; suffix: string };
  disabled?: boolean;
  nameLabel?: string;
}) {
  const nameId = useId();
  const slugId = useId();
  const { status, slug } = address;
  const bad = status !== null && status.state !== "free";
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={nameLabel} htmlFor={nameId} optional hint="Shown on your project. It can be the same as someone else's.">
        <Input id={nameId} value={address.name} maxLength={NAME_MAX_CHARS} disabled={disabled} onChange={(e) => address.setName(e.target.value)} placeholder="Study timer" />
      </Field>
      <Field
        label="Address"
        htmlFor={slugId}
        hint={status?.state === "free" ? "Free. It stays the same when you ask for changes." : status === null && slug ? "Checking..." : "Where your app will live. Each address belongs to one member."}
        error={bad ? status.message : undefined}
      >
        <div className="flex min-w-0 items-center rounded-md border border-input bg-card text-[15px] transition-colors focus-within:border-signal focus-within:ring-2 focus-within:ring-signal/25 hover:border-ink-3 has-aria-invalid:border-danger">
          <span className="pl-3 text-ink-3 max-sm:hidden">{format.prefix}</span>
          <Input
            id={slugId}
            value={slug}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            aria-invalid={bad}
            aria-describedby={bad ? `${slugId}-error` : `${slugId}-hint`}
            onChange={(e) => address.setSlug(e.target.value)}
            className="min-w-0 flex-1 border-0 px-1 font-mono text-[14px] ring-0 hover:border-0 focus-visible:border-0 focus-visible:ring-0 max-sm:px-3"
          />
          <span className="pr-3 text-ink-3 max-sm:hidden">{format.suffix}</span>
        </div>
        {bad && status.state !== "invalid" && status.suggestion ? (
          <button type="button" disabled={disabled} onClick={() => address.setSlug(status.suggestion!)} className="w-fit text-[13px] text-ink-2 underline underline-offset-4 hover:text-ink">
            Try {status.suggestion}
          </button>
        ) : null}
      </Field>
    </div>
  );
}
