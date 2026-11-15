import Link from "next/link";
import { cn } from "@/lib/utils";
import type { SlotSummary } from "@/lib/invites/slots";

/**
 * The member's invitations as ten "ticket stubs": filled = redeemed, outlined cobalt = pending, empty = available.
 * Real state, not decoration.
 */
export function SlotMeter({ slots, className }: { slots: SlotSummary; className?: string }) {
  if (slots.unlimited) {
    return (
      <Link
        href="/invites"
        className={cn("grid gap-1 rounded-md border border-rule px-3 py-2.5 transition-colors hover:border-rule-strong hover:bg-paper-2/60", className)}
      >
        <span className="flex items-baseline justify-between text-[13px]">
          <span className="text-ink-2">Invitations</span>
          <span className="font-mono text-xs text-ink">Unlimited</span>
        </span>
        <span className="font-mono text-[11px] text-ink-3">
          {slots.redeemed} accepted, {slots.pending} waiting
        </span>
      </Link>
    );
  }
  const cells = Array.from({ length: slots.cap }, (_, i) =>
    i < slots.redeemed ? "redeemed" : i < slots.redeemed + slots.pending ? "pending" : "open",
  );
  return (
    <Link
      href="/invites"
      className={cn("grid gap-2 rounded-md border border-rule px-3 py-2.5 transition-colors hover:border-rule-strong hover:bg-paper-2/60", className)}
    >
      <span className="flex items-baseline justify-between text-[13px]">
        <span className="text-ink-2">Invitations</span>
        <span className="font-mono text-xs text-ink">
          {slots.available} <span className="text-ink-3">left</span>
        </span>
      </span>
      <span aria-hidden className="grid grid-cols-10 gap-[3px]">
        {cells.map((state, i) => (
          <span
            key={i}
            className={cn(
              "h-2.5 rounded-[1px]",
              state === "redeemed" && "bg-ink",
              state === "pending" && "border border-signal bg-signal-wash",
              state === "open" && "border border-rule-strong",
            )}
          />
        ))}
      </span>
    </Link>
  );
}
