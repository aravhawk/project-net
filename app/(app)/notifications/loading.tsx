import { Page } from "@/components/shell/page";
import { SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page>
      <div className="grid gap-3 px-4 pt-6 pb-5 sm:px-6 md:pt-10">
        <SkeletonBar className="h-10 w-56" />
        <SkeletonBar className="h-4 w-24" />
      </div>
      <div role="status" aria-label="Loading" className="divide-y divide-rule border-y border-rule">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex items-start gap-3 px-4 py-3.5 sm:px-6">
            <SkeletonBar className="size-9 shrink-0" />
            <div className="grid flex-1 gap-2">
              <SkeletonBar className="h-4 w-4/5" />
              <SkeletonBar className="h-4 w-2/5" />
            </div>
            <SkeletonBar className="h-3 w-10" />
          </div>
        ))}
      </div>
    </Page>
  );
}
