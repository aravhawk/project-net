import { Page } from "@/components/shell/page";
import { ChipRowSkeleton, FeedSkeleton, SkeletonBar } from "@/components/feed/skeleton";

// Mirrors a space: label and name beside the join and new-entry buttons, description, counts, kind chips, the feed.
export default function Loading() {
  return (
    <Page>
      <div aria-hidden className="grid gap-5 px-4 pt-6 pb-6 sm:px-6 md:pt-10">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <div className="flex h-4 items-center">
              <SkeletonBar className="h-3 w-12" />
            </div>
            <div className="mt-1 flex h-[2.45rem] items-center md:h-[3rem]">
              <SkeletonBar className="h-8 w-56 md:h-10" />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-1">
            <SkeletonBar className="h-10 w-20" />
            <SkeletonBar className="h-10 w-44" />
          </div>
        </div>
        <div className="grid gap-1.5">
          <SkeletonBar className="h-4 w-full max-w-[60ch]" />
          <SkeletonBar className="h-4 w-1/2 max-w-[30ch]" />
        </div>
        <SkeletonBar className="h-3 w-48" />
        <div className="grid gap-2 border-t border-rule pt-4">
          <SkeletonBar className="h-4 w-16" />
          <div className="flex items-center gap-2">
            <SkeletonBar className="size-6" />
            <SkeletonBar className="h-4 w-32" />
          </div>
        </div>
      </div>
      <div className="px-4 pb-5 sm:px-6">
        <ChipRowSkeleton />
      </div>
      <FeedSkeleton />
    </Page>
  );
}
