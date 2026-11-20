import { cn } from "@/lib/utils";

/**
 * A check that draws itself in (stroke-dashoffset, 200ms). The one hand-drawn glyph in the agent interface: an icon
 * font glyph is a filled shape and cannot be drawn along its stroke.
 */
export function DrawCheck({ className, strokeWidth = 1.8 }: { className?: string; strokeWidth?: number }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={cn("size-3.5 shrink-0", className)}>
      <path
        d="M3 8.6 6.3 11.8 13 4.6"
        pathLength={16}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="pn-draw"
      />
    </svg>
  );
}
