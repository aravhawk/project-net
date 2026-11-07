import { cn } from "@/lib/utils";

/**
 * A member's invitations drawn as numbered ticket stubs: filled = accepted, cobalt outline = waiting
 * to be accepted, empty outline = still available. Same visual language as the in-app `SlotMeter`,
 * sized for reading. Server-safe and purely presentational.
 */
export function StubRow({
  accepted,
  waiting,
  cap = 10,
  className,
}: {
  accepted: number;
  waiting: number;
  cap?: number;
  className?: string;
}) {
  const state = (i: number) => (i < accepted ? "accepted" : i < accepted + waiting ? "waiting" : "open");
  const open = Math.max(0, cap - accepted - waiting);
  return (
    <figure className={cn("m-0", className)}>
      <ol
        className="grid list-none grid-cols-10 gap-1 p-0 sm:gap-1.5"
        aria-label={`${cap} invitations: ${accepted} accepted, ${waiting} waiting, ${open} available`}
      >
        {Array.from({ length: cap }, (_, i) => {
          const s = state(i);
          return (
            <li
              key={i}
              data-state={s}
              className={cn(
                "relative flex h-16 items-end justify-center rounded-[3px] border pb-1.5 font-mono text-[11px] leading-none sm:h-20 sm:pb-2 sm:text-xs",
                // perforation near the top of each stub
                "before:absolute before:inset-x-1 before:top-3 before:h-px before:bg-[repeating-linear-gradient(to_right,currentColor_0_3px,transparent_3px_6px)] before:opacity-40 sm:before:top-4",
                s === "accepted" && "border-ink bg-ink text-paper",
                s === "waiting" && "border-signal bg-signal-wash text-signal",
                s === "open" && "border-rule-strong text-ink-3",
              )}
            >
              <span aria-hidden>{i + 1}</span>
            </li>
          );
        })}
      </ol>
      <figcaption className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-ink-2">
        <span className="inline-flex items-center gap-2">
          <span aria-hidden className="h-2.5 w-4 rounded-[1px] bg-ink" />
          Accepted
        </span>
        <span className="inline-flex items-center gap-2">
          <span aria-hidden className="h-2.5 w-4 rounded-[1px] border border-signal bg-signal-wash" />
          Waiting
        </span>
        <span className="inline-flex items-center gap-2">
          <span aria-hidden className="h-2.5 w-4 rounded-[1px] border border-rule-strong" />
          Available
        </span>
      </figcaption>
    </figure>
  );
}
