"use client";

import { useId, useState } from "react";
import { COLLECTION_LIMITS, type CollectionVisibility } from "@/lib/collections/limits";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { cn } from "@/lib/utils";

export type CollectionValues = { name: string; description: string; visibility: CollectionVisibility };

const VISIBILITY: { value: CollectionVisibility; label: string; body: string }[] = [
  { value: "private", label: "Only me", body: "Nobody else can find or open it." },
  { value: "members", label: "Members", body: "Any member can open it from your profile." },
];

/** Name, description and visibility. Shared by "New collection" and "Edit collection". */
export function CollectionForm({
  initial,
  submitLabel,
  pendingLabel,
  onSubmit,
  onCancel,
}: {
  initial?: Partial<CollectionValues>;
  submitLabel: string;
  pendingLabel: string;
  onSubmit: (values: CollectionValues) => Promise<{ ok: true } | { ok: false; error: string }>;
  onCancel: () => void;
}) {
  const uid = useId();
  const [values, setValues] = useState<CollectionValues>({ name: "", description: "", visibility: "private", ...initial });
  const [error, setError] = useState<{ field: "name" | "description" | "form"; message: string } | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!values.name.trim()) {
      setError({ field: "name", message: "Give the collection a name." });
      return;
    }
    setPending(true);
    setError(null);
    const res = await onSubmit(values);
    setPending(false);
    if (!res.ok) {
      const field = /name/i.test(res.error) ? "name" : /description/i.test(res.error) ? "description" : "form";
      setError({ field, message: res.error });
    }
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-5">
      <Field
        label="Name"
        htmlFor={`${uid}-name`}
        error={error?.field === "name" ? error.message : undefined}
        hint={
          <span className="flex justify-between gap-3">
            <span>Short and specific works best.</span>
            <span className="font-mono text-xs tabular-nums">
              {values.name.length} / {COLLECTION_LIMITS.name}
            </span>
          </span>
        }
      >
        <Input
          id={`${uid}-name`}
          value={values.name}
          autoFocus
          autoComplete="off"
          maxLength={COLLECTION_LIMITS.name}
          aria-invalid={error?.field === "name" ? true : undefined}
          aria-describedby={`${uid}-name-hint`}
          onChange={(e) => {
            setValues({ ...values, name: e.target.value });
            if (error) setError(null);
          }}
        />
      </Field>

      <Field
        label="Description"
        optional
        htmlFor={`${uid}-desc`}
        error={error?.field === "description" ? error.message : undefined}
        hint={
          <span className="flex justify-end">
            <span className="font-mono text-xs tabular-nums">
              {values.description.length} / {COLLECTION_LIMITS.description}
            </span>
          </span>
        }
      >
        <Textarea
          id={`${uid}-desc`}
          rows={3}
          value={values.description}
          maxLength={COLLECTION_LIMITS.description}
          className="min-h-20"
          onChange={(e) => setValues({ ...values, description: e.target.value })}
        />
      </Field>

      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-sm font-medium text-ink">Who can see it</legend>
        {VISIBILITY.map((v) => (
          <label
            key={v.value}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors",
              values.visibility === v.value ? "border-signal/50 bg-signal-wash/50" : "border-rule hover:border-rule-strong",
            )}
          >
            <input
              type="radio"
              name={`${uid}-visibility`}
              value={v.value}
              checked={values.visibility === v.value}
              onChange={() => setValues({ ...values, visibility: v.value })}
              data-haptic="selection"
              className="mt-1 size-4 shrink-0 accent-signal"
            />
            <span className="grid gap-0.5">
              <span className="text-sm font-medium text-ink">{v.label}</span>
              <span className="text-[13px] leading-snug text-ink-3">{v.body}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {error?.field === "form" ? (
        <p role="alert" className="text-[13px] text-danger">
          {error.message}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? pendingLabel : submitLabel}
        </Button>
      </div>
    </form>
  );
}
