import { Suspense, ViewTransition } from "react";
import { cn } from "@/lib/utils";

function Bar({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <div aria-hidden style={style} className={cn("animate-pulse rounded-sm bg-paper-3 motion-reduce:animate-none", className)} />;
}

/** Shaped like EntryRow: kind line, serif title, two summary lines, author and counts. */
export function EntryRowSkeleton() {
  return (
    <div className="grid gap-3 px-4 py-5 sm:px-6">
      <div className="flex items-center gap-3">
        <Bar className="h-3 w-16" />
        <Bar className="h-3 w-20" />
        <Bar className="ml-auto h-3 w-8" />
      </div>
      <div className="grid gap-2">
        <Bar className="h-6 w-4/5" />
        <Bar className="h-4 w-full" />
        <Bar className="h-4 w-3/5" />
      </div>
      <div className="flex items-center gap-2">
        <Bar className="size-5" />
        <Bar className="h-3.5 w-36" />
        <Bar className="ml-auto h-3.5 w-24" />
      </div>
    </div>
  );
}

/**
 * The box PageHeader draws: same padding, the title's line height, and (optionally) one description line. A skeleton
 * built from this lands its content exactly where the real header will, so nothing shifts when the page arrives.
 */
export function PageHeaderSkeleton({ description = false, className }: { description?: boolean; className?: string }) {
  return (
    <div aria-hidden className={cn("px-4 pt-6 pb-5 sm:px-6 md:pt-10", className)}>
      <div className="flex h-[2.2rem] items-center md:h-[2.75rem]">
        <Bar className="h-7 w-36 md:h-9" />
      </div>
      {description ? (
        <div className="mt-2 flex h-[1.525rem] items-center">
          <Bar className="h-4 w-72 max-w-full" />
        </div>
      ) : null}
    </div>
  );
}

/** The row of kind chips (KindFilter): 40px tall on phones, 32px from sm up. */
export function ChipRowSkeleton({ count = 5, className }: { count?: number; className?: string }) {
  return (
    <div aria-hidden className={cn("flex gap-1.5", className)}>
      {Array.from({ length: count }, (_, i) => (
        <Bar key={i} className="h-10 w-20 shrink-0 sm:h-8" />
      ))}
    </div>
  );
}

/** Underline tabs (UnderlineTabs): 44px tall with a hairline under them. */
export function TabsSkeleton({ widths = ["w-20", "w-20"], className }: { widths?: string[]; className?: string }) {
  return (
    <div aria-hidden className={cn("flex h-11 items-center gap-6 border-b border-rule", className)}>
      {widths.map((w, i) => (
        <Bar key={i} className={cn("h-4", w)} />
      ))}
    </div>
  );
}

export function FeedSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="divide-y divide-rule border-y border-rule">
      {Array.from({ length: rows }, (_, i) => (
        <EntryRowSkeleton key={i} />
      ))}
    </div>
  );
}

export function RailSkeleton() {
  return (
    <div aria-hidden className="grid gap-8">
      {[3, 5, 1].map((n, i) => (
        <div key={i} className="grid gap-3">
          <Bar className="h-4 w-28" />
          {Array.from({ length: n }, (_, j) => (
            // The first block stands in for "Your spaces", which is tiles (SpaceTiles), not text rows.
            <Bar key={j} className={i === 0 ? "h-14 w-full rounded-md" : "h-5 w-full"} />
          ))}
        </div>
      ))}
    </div>
  );
}

export { Bar as SkeletonBar };

/**
 * A feed's Suspense boundary: while the list loads its skeleton stands in, and when the rows arrive the two crossfade
 * (the same short fade as a page swap) instead of snapping. Give it a `key` that changes with the filter, so switching
 * tabs or chips shows the skeleton again. Only a transition triggers the fade, so a first, server rendered paint is
 * never delayed or faded.
 */
export function FeedSuspense({ fallback, children }: { fallback: React.ReactNode; children: React.ReactNode }) {
  return (
    <Suspense fallback={<ViewTransition exit="pn-out" default="none">{fallback}</ViewTransition>}>
      <ViewTransition enter="pn-in" default="none">
        {children}
      </ViewTransition>
    </Suspense>
  );
}
