"use client";

import { useRef, useState } from "react";
import { XIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";
import { LIMITS, normalizeTag } from "@/lib/entries/limits";

/** Chips with keyboard support: Enter or comma adds, Backspace on an empty field removes the last, each chip has its own Remove button in the tab order. Changes are announced to screen readers. */
export function TagsInput({
  id,
  value,
  onChange,
  invalid,
  describedBy,
}: {
  id: string;
  value: string[];
  onChange: (tags: string[]) => void;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [live, setLive] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const full = value.length >= LIMITS.tags;

  function commit(raw: string) {
    const parts = raw.split(/[,\n]/).map(normalizeTag).filter(Boolean);
    if (parts.length === 0) {
      setText("");
      return true;
    }
    const next = [...value];
    for (const tag of parts) {
      if (!/^[a-z0-9-]+$/.test(tag)) {
        setNote("Tags use letters, numbers and hyphens.");
        return false;
      }
      if (tag.length > LIMITS.tagLength) {
        setNote(`Tags can be up to ${LIMITS.tagLength} characters.`);
        return false;
      }
      if (next.includes(tag)) continue;
      if (next.length >= LIMITS.tags) {
        setNote(`Use at most ${LIMITS.tags} tags.`);
        return false;
      }
      next.push(tag);
    }
    setNote(null);
    setText("");
    onChange(next);
    haptic("selection");
    const added = next.filter((t) => !value.includes(t));
    if (added.length) setLive(`Added tag ${added.join(", ")}. ${next.length} of ${LIMITS.tags}.`);
    return true;
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === ",") {
      // Enter inside a tag field adds the tag; it never submits the form.
      e.preventDefault();
      if (text.trim()) commit(text);
    } else if (e.key === "Backspace" && text === "" && value.length) {
      setLive(`Removed tag ${value[value.length - 1]}.`);
      onChange(value.slice(0, -1));
      haptic("selection");
    }
  }

  return (
    <div className="grid gap-1.5">
      <span role="status" aria-live="polite" className="sr-only">
        {live}
      </span>
      <div
        onClick={() => inputRef.current?.focus()}
        className={cn(
          "flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-input bg-card px-2 py-1.5 transition-colors hover:border-ink-3 focus-within:border-signal focus-within:ring-2 focus-within:ring-signal/25",
          invalid && "border-danger",
        )}
      >
        {value.map((tag) => (
          <span key={tag} className="inline-flex h-7 items-center gap-1 rounded-md border border-rule-strong bg-paper-2 pr-1 pl-2 font-mono text-[13px] text-ink">
            {tag}
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              data-haptic="selection"
              onClick={(e) => {
                e.stopPropagation();
                onChange(value.filter((t) => t !== tag));
                setLive(`Removed tag ${tag}.`);
                inputRef.current?.focus();
              }}
              className="grid size-5 place-items-center rounded-md text-ink-3 hover:bg-paper-3 hover:text-ink"
            >
              <XIcon className="size-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          value={text}
          disabled={full && !text}
          onChange={(e) => {
            setText(e.target.value);
            if (note) setNote(null);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => text.trim() && commit(text)}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (/[,\n]/.test(pasted)) {
              e.preventDefault();
              commit(`${text}${pasted}`);
            }
          }}
          enterKeyHint="done"
          autoCapitalize="none"
          autoCorrect="off"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          placeholder={value.length === 0 ? "robotics, rust, tide-models" : full ? "" : "Add a tag"}
          className="h-7 min-w-28 flex-1 bg-transparent px-1 text-[15px] text-ink outline-none placeholder:text-ink-3 disabled:cursor-not-allowed"
        />
      </div>
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <p role={note ? "alert" : undefined} className={note ? "text-danger" : "text-ink-3"}>
          {note ?? "Enter or comma adds a tag."}
        </p>
        <span className="font-mono text-xs text-ink-3 tabular-nums">
          {value.length >= LIMITS.tags - 1 ? `${value.length} / ${LIMITS.tags}` : null}
        </span>
      </div>
    </div>
  );
}
