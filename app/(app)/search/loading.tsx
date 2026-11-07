import { Page } from "@/components/shell/page";
import { FeedSkeleton, SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page>
      <div className="grid gap-3 px-4 pt-6 pb-5 sm:px-6 md:pt-10">
        <SkeletonBar className="h-10 w-32" />
        <SkeletonBar className="h-4 w-72 max-w-full" />
      </div>
      <FeedSkeleton />
    </Page>
  );
}
