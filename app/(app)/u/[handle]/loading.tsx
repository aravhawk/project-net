import { Page } from "@/components/shell/page";
import { FeedSkeleton, SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page>
      <div className="flex gap-5 px-4 pt-6 pb-6 sm:px-6 md:pt-10">
        <SkeletonBar className="size-20 shrink-0 sm:size-24" />
        <div className="grid flex-1 content-start gap-3">
          <SkeletonBar className="h-9 w-64 max-w-full" />
          <SkeletonBar className="h-4 w-40" />
          <SkeletonBar className="h-6 w-56 max-w-full" />
        </div>
      </div>
      <FeedSkeleton rows={3} />
    </Page>
  );
}
