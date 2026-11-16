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
