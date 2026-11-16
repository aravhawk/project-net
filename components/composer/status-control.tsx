"use client";

import { cn } from "@/lib/utils";
import { PROJECT_STATUS_LABEL } from "@/lib/format";
import type { ProjectStatus } from "@/components/entry/kind-mark";

const ORDER: ProjectStatus[] = ["idea", "building", "shipped", "paused", "archived"];

/** Segmented control for project status. Native radios, so arrow keys and form semantics come for free. */
export function StatusControl({
  name,
  value,
  onChange,
  labelledBy,
}: {
  name: string;
  value: ProjectStatus;
  onChange: (status: ProjectStatus) => void;
  labelledBy: string;
}) {
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="grid grid-cols-5 overflow-hidden rounded-md border border-input">
      {ORDER.map((status, i) => (
        <label
          key={status}
          className={cn(
            "relative grid h-10 cursor-pointer place-items-center px-1 text-[13px] font-medium transition-colors has-[:focus-visible]:z-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-signal",
            i > 0 && "border-l border-input",
            value === status ? "bg-signal-wash text-signal" : "bg-card text-ink-2 hover:bg-paper-2 hover:text-ink",
          )}
        >
          <input
            type="radio"
            name={name}
            value={status}
            checked={value === status}
            onChange={() => onChange(status)}
            data-haptic="selection"
            className="sr-only"
          />
          {PROJECT_STATUS_LABEL[status]}
        </label>
      ))}
    </div>
  );
}
