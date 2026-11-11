import Link from "next/link";
import { cn } from "@/lib/utils";

/** Typographic mark: a square stamp with the network's initials. */
export function Mark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid size-8 shrink-0 place-items-center rounded-md border border-ink bg-paper font-serif text-[15px] italic leading-none font-medium tracking-tight text-ink",
        className,
      )}
    >
      Pn
    </span>
  );
}

export function Wordmark({ href = "/home", compact = false, className }: { href?: string; compact?: boolean; className?: string }) {
  return (
    <Link href={href} className={cn("inline-flex min-h-10 items-center gap-2.5 text-ink", className)} aria-label="The Project Network, home">
      <Mark />
      {compact ? null : (
        <span className="type-display text-[1.1rem] leading-none whitespace-nowrap">The Project Network</span>
      )}
    </Link>
  );
}
