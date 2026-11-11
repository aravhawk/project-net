import { Page } from "@/components/shell/page";
import { SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page>
      <div className="grid gap-3 px-4 pt-6 pb-5 sm:px-6 md:pt-10">
        <SkeletonBar className="h-10 w-32" />
        <SkeletonBar className="h-4 w-80 max-w-full" />
      </div>
      <div role="status" aria-label="Loading" className="divide-y divide-rule border-y border-rule">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-2 px-4 py-4 sm:px-6">
            <SkeletonBar className="h-6 w-1/2" />
            <SkeletonBar className="h-3.5 w-2/3" />
          </div>
        ))}
      </div>
    </Page>
  );
}
