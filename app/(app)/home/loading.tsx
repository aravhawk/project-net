import { Page } from "@/components/shell/page";
import { ChipRowSkeleton, FeedSkeleton, PageHeaderSkeleton, RailSkeleton, TabsSkeleton } from "@/components/feed/skeleton";

// Mirrors home/page.tsx box for box: header (tight bottom), Following/Discover tabs, kind chips, then the feed.
export default function Loading() {
  return (
    <Page aside={<RailSkeleton />}>
      <PageHeaderSkeleton className="pb-3 md:pb-4" />
      <div className="grid gap-3 px-4 sm:px-6">
        <TabsSkeleton />
        <ChipRowSkeleton />
      </div>
      <div className="mt-5">
        <FeedSkeleton />
      </div>
    </Page>
  );
}
