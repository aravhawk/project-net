import { Page } from "@/components/shell/page";
import { SkeletonBar } from "@/components/feed/skeleton";

/**
 * Skeleton shaped like an entry: kind line, title, byline, action bar, body lines. It sits in the same `Page`
 * column as the real entry (left aligned with the rail's content edge); a centred column here would slide sideways
 * when the entry arrives.
 */
export default function Loading() {
  return (
    <Page>
      <div role="status" aria-label="Loading entry" className="grid gap-7 pt-5 md:pt-10">
        <div className="grid gap-4 px-4 sm:px-6">
          <SkeletonBar className="h-4 w-40" />
          <div className="grid gap-2.5">
            <SkeletonBar className="h-9 w-11/12 md:h-12" />
            <SkeletonBar className="h-9 w-2/3 md:h-12" />
          </div>
          <div className="flex items-center gap-3 pt-1">
            <SkeletonBar className="size-8" />
            <div className="grid gap-1.5">
              <SkeletonBar className="h-3.5 w-44" />
              <SkeletonBar className="h-3 w-28" />
            </div>
          </div>
        </div>
        <div className="flex gap-2 border-y border-rule px-4 py-3 sm:px-6">
          <SkeletonBar className="h-10 w-28" />
          <SkeletonBar className="h-10 w-24" />
        </div>
        <div className="grid gap-3 px-4 sm:px-6">
          {[100, 96, 92, 98, 60].map((w, i) => (
            <SkeletonBar key={i} className="h-4" style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
    </Page>
  );
}
