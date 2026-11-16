import { Page } from "@/components/shell/page";
import { PageHeaderSkeleton, SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page>
      <PageHeaderSkeleton />
      <div role="status" aria-label="Loading" className="divide-y divide-rule border-y border-rule">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-1 px-4 py-4 sm:px-6">
            <SkeletonBar className="h-7 w-1/2" />
            <SkeletonBar className="h-5 w-2/3" />
          </div>
        ))}
      </div>
    </Page>
  );
}
