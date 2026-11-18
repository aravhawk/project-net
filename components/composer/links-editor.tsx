"use client";

import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { LIMITS } from "@/lib/entries/limits";
import type { Link } from "@/lib/db/schema";

/** Editable list of labeled https links, up to six. Errors arrive as `links.<i>.label|url`. */
export function LinksEditor({
  idPrefix,
  value,
  onChange,
  errors,
  quickAdd = [],
}: {
  idPrefix: string;
  value: Link[];
  onChange: (links: Link[]) => void;
  errors: Record<string, string>;
  /** Labels offered as one-tap additions (for example DOI, arXiv, PDF). */
  quickAdd?: string[];
}) {
  const full = value.length >= LIMITS.links;
  const add = (label = "") => onChange([...value, { label, url: "" }]);
  const set = (i: number, patch: Partial<Link>) => onChange(value.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <div className="grid gap-3">
      {value.length > 0 ? (
        <ul className="grid gap-3">
          {value.map((link, i) => {
            const labelErr = errors[`links.${i}.label`];
            const urlErr = errors[`links.${i}.url`];
            return (
              <li key={i} className="grid gap-1.5">
                <div className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-start gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_2.5rem]">
                  <Input
                    id={`${idPrefix}-${i}-label`}
                    aria-label={`Link ${i + 1} label`}
                    value={link.label}
                    maxLength={LIMITS.linkLabel + 20}
                    onChange={(e) => set(i, { label: e.target.value })}
                    placeholder="Label"
                    aria-invalid={labelErr ? true : undefined}
                    className="col-start-1 row-start-1"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    aria-label={`Remove link ${i + 1}`}
                    data-haptic="selection"
                    onClick={() => onChange(value.filter((_, j) => j !== i))}
                    className="col-start-2 row-start-1 size-10 sm:col-start-3"
                  >
                    <TrashIcon />
                  </Button>
                  <Input
                    id={`${idPrefix}-${i}-url`}
                    aria-label={`Link ${i + 1} address`}
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={link.url}
                    onChange={(e) => set(i, { url: e.target.value })}
                    placeholder="https://"
                    aria-invalid={urlErr ? true : undefined}
                    className="col-span-2 row-start-2 sm:col-span-1 sm:col-start-2 sm:row-start-1"
                  />
                </div>
                {labelErr || urlErr ? (
                  <p role="alert" className="text-[13px] text-danger">
                    {labelErr ?? urlErr}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={full} data-haptic="selection" onClick={() => add()}>
          <PlusIcon /> Add link
        </Button>
        {quickAdd.map((label) => (
          <Button key={label} type="button" variant="ghost" size="sm" disabled={full} data-haptic="selection" onClick={() => add(label)}>
            <PlusIcon /> {label}
          </Button>
        ))}
        <span className="ml-auto font-mono text-xs text-ink-3 tabular-nums">
          {value.length >= LIMITS.links - 1 ? `${value.length} / ${LIMITS.links}` : null}
        </span>
      </div>
    </div>
  );
}
