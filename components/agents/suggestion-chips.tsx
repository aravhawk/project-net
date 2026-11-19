"use client";

import { cn } from "@/lib/utils";

/** First-prompt ideas as a row of 10px-corner chips: one scrolling line on a phone, wrapping from tablet up. */
export function SuggestionChips({
  items,
  onPick,
  disabled = false,
  className,
}: {
  items: readonly string[];
  onPick: (text: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div role="group" aria-label="Suggestions" className={cn("no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0", className)}>
      {items.map((text) => (
        <button
          key={text}
          type="button"
          disabled={disabled}
          onClick={() => onPick(text)}
          data-haptic="selection"
          className="h-8 shrink-0 rounded-md border border-rule bg-paper px-3 text-[13px] whitespace-nowrap text-ink-2 transition-[background-color,border-color,color,transform] hover:border-rule-strong hover:bg-paper-2 hover:text-ink disabled:pointer-events-none disabled:opacity-50 motion-safe:active:scale-[0.98] max-sm:h-10"
        >
          {text}
        </button>
      ))}
    </div>
  );
}
