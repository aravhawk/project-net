import { cn } from "@/lib/utils";

/** Three dots in signal that pulse in turn. Decorative: the label beside them carries the meaning. */
export function ThinkingDots({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex items-center gap-[3px]", className)}>
      {[0, 1, 2].map((i) => (
        <span key={i} className="pn-dot size-1 rounded-full bg-signal" style={{ "--pn-i": i } as React.CSSProperties} />
      ))}
    </span>
  );
}

/**
 * The current status verb ("Planning", "Writing App.tsx"): a band of ink sweeps across ink-3 text, with a three dot
 * pulse in signal beside it. Under reduced motion the label is static ink-2 and the dots hold still. When `active` is
 * false it is a plain label. `live` makes it a polite live region so a screen reader hears the verb change.
 */
export function ThinkingShimmer({
  children,
  active = true,
  dots = true,
  live = false,
  className,
}: {
  children: React.ReactNode;
  active?: boolean;
  dots?: boolean;
  live?: boolean;
  className?: string;
}) {
  return (
    <span
      {...(live ? { role: "status", "aria-live": "polite" as const } : {})}
      className={cn("inline-flex min-w-0 items-center gap-2 text-sm", className)}
    >
      {active && dots ? <ThinkingDots /> : null}
      <span className={cn("truncate", active ? "pn-shimmer" : "text-ink-2")}>{children}</span>
    </span>
  );
}
