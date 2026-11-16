import { Page } from "@/components/shell/page";
import { PageHeaderSkeleton, SkeletonBar } from "@/components/feed/skeleton";

// The search landing state: title, the search box, the one-paragraph hint. Results appear in place when a query runs.
export default function Loading() {
  return (
    <Page>
      <PageHeaderSkeleton />
      <div role="status" aria-label="Loading" className="grid gap-4 px-4 pb-6 sm:px-6">
        <SkeletonBar className="h-11 w-full" />
        <div className="grid gap-1.5">
          <SkeletonBar className="h-3.5 w-full max-w-[60ch]" />
          <SkeletonBar className="h-3.5 w-2/3 max-w-[40ch]" />
        </div>
      </div>
    </Page>
  );
}
