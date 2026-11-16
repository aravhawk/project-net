import { cn } from "@/lib/utils";

/**
 * One physical key. Sentence-case sans at 12px so "Ctrl" and the Command glyph read at a glance (the old hint was 11px
 * monospace with the keys run together). A multi-key shortcut is several keycaps, never one string.
 */
export function Keycap({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-sm border border-rule-strong bg-card px-1.5 font-sans text-xs leading-none font-medium text-ink-2",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** A row of keycaps with room between them. Hidden from screen readers unless `decorative` is false: usually the control it sits in names itself. */
export function Keys({
  keys,
  className,
  keyClassName,
  decorative = true,
}: {
  keys: readonly string[];
  className?: string;
  keyClassName?: string;
  decorative?: boolean;
}) {
  return (
    <span aria-hidden={decorative || undefined} className={cn("inline-flex items-center gap-1", className)}>
      {keys.map((k, i) => (
        <Keycap key={i} className={cn(k === "⌘" && "text-[15px]", keyClassName)}>
          {k}
        </Keycap>
      ))}
    </span>
  );
}
