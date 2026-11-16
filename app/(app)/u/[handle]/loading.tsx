import { Page } from "@/components/shell/page";
import { FeedSkeleton, SkeletonBar, TabsSkeleton } from "@/components/feed/skeleton";

// Mirrors a typical profile: avatar and name block, action row, a short bio, a few detail rows, tabs, then the list.
export default function Loading() {
  return (
    <Page>
      <div aria-hidden className="px-4 pt-6 pb-8 sm:px-6 md:pt-10">
        <div className="flex gap-5 sm:gap-7">
          <SkeletonBar className="size-20 shrink-0 sm:size-24" />
          <div className="grid min-w-0 flex-1 content-start gap-1.5">
            <div className="flex h-4 items-center">
              <SkeletonBar className="h-3 w-24" />
            </div>
            <div className="flex h-[2.15rem] items-center md:h-10">
              <SkeletonBar className="h-7 w-56 max-w-full md:h-8" />
            </div>
            <div className="flex h-[1.4rem] items-center">
              <SkeletonBar className="h-4 w-28" />
            </div>
          </div>
        </div>
        <div className="mt-5 flex items-center gap-2">
          <SkeletonBar className="h-10 w-28" />
        </div>
        <div className="mt-5 grid max-w-[60ch] gap-2">
          <SkeletonBar className="h-4 w-full" />
          <SkeletonBar className="h-4 w-4/5" />
          <SkeletonBar className="h-4 w-2/3 sm:hidden" />
        </div>
        <div className="mt-6 divide-y divide-rule border-y border-rule">
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid gap-x-6 gap-y-0.5 py-2.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-baseline">
              <div className="flex h-4 items-center">
                <SkeletonBar className="h-3 w-16" />
              </div>
              <div className="flex h-[1.4rem] items-center">
                <SkeletonBar className="h-4 w-40 max-w-full" />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="px-4 sm:px-6">
        <TabsSkeleton widths={["w-16", "w-20", "w-24"]} />
      </div>
      <div className="mt-5" role="status" aria-label="Loading">
        <FeedSkeleton rows={3} />
      </div>
    </Page>
  );
}
