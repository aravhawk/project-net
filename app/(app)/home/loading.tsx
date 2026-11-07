import { Page } from "@/components/shell/page";
import { FeedSkeleton, RailSkeleton, SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page aside={<RailSkeleton />}>
      <div className="px-4 pt-6 pb-4 sm:px-6 md:pt-10">
        <SkeletonBar className="h-10 w-32" />
      </div>
      <div className="grid gap-3 px-4 pb-5 sm:px-6">
        <div className="flex gap-6 border-b border-rule pb-3">
          <SkeletonBar className="h-5 w-20" />
          <SkeletonBar className="h-5 w-20" />
        </div>
        <div className="flex gap-1.5">
          {Array.from({ length: 5 }, (_, i) => (
            <SkeletonBar key={i} className="h-8 w-20" />
          ))}
        </div>
      </div>
      <FeedSkeleton />
    </Page>
  );
}
