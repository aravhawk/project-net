import { Page } from "@/components/shell/page";
import { SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page wide>
      <div className="grid gap-3 px-4 pt-6 pb-5 sm:px-6 md:pt-10">
        <SkeletonBar className="h-10 w-40" />
        <SkeletonBar className="h-4 w-80 max-w-full" />
      </div>
      <div role="status" aria-label="Loading" className="divide-y divide-rule border-y border-rule">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="grid gap-3 px-4 py-7 sm:px-6">
            <SkeletonBar className="h-8 w-56" />
            <SkeletonBar className="h-4 w-full max-w-md" />
          </div>
        ))}
      </div>
    </Page>
  );
}
