import { Page } from "@/components/shell/page";
import { PageHeaderSkeleton, SkeletonBar } from "@/components/feed/skeleton";

// Same column as the real page (not `wide`), or every row would jump narrower when the content arrives.
export default function Loading() {
  return (
    <Page>
      <PageHeaderSkeleton />
      <div role="status" aria-label="Loading" className="divide-y divide-rule border-y border-rule">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="grid gap-x-8 gap-y-4 px-4 py-7 sm:px-6 md:grid-cols-[minmax(0,1fr)_14rem] md:items-start">
            <div className="grid gap-2">
              <SkeletonBar className="h-8 w-56 md:h-9" />
              <SkeletonBar className="h-4 w-full max-w-md" />
              <SkeletonBar className="h-4 w-2/3 max-w-sm" />
            </div>
            <div className="flex items-center justify-between gap-4 md:grid md:justify-items-end">
              <SkeletonBar className="h-8 w-28" />
              <SkeletonBar className="h-10 w-20" />
            </div>
          </div>
        ))}
      </div>
    </Page>
  );
}
