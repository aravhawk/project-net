import { SkeletonBar } from "@/components/feed/skeleton";
import { Page } from "@/components/shell/page";

export default function Loading() {
  return (
    <Page>
      <div className="grid gap-3 px-4 pt-6 pb-5 sm:px-6 md:pt-10">
        <SkeletonBar className="h-10 w-56" />
        <SkeletonBar className="h-4 w-4/5 max-w-[34rem]" />
      </div>
      <div role="status" aria-label="Loading invitations" className="grid gap-10 px-4 sm:px-6">
        <div className="grid gap-4">
          <SkeletonBar className="h-4 w-40" />
          <div className="grid grid-cols-10 gap-1.5">
            {Array.from({ length: 10 }, (_, i) => (
              <SkeletonBar key={i} className="h-16 sm:h-20" />
            ))}
          </div>
        </div>
        <div className="grid gap-4 border-t border-rule pt-8">
          <SkeletonBar className="h-4 w-32" />
          <div className="grid gap-4 sm:grid-cols-2">
            <SkeletonBar className="h-11" />
            <SkeletonBar className="h-11" />
          </div>
          <SkeletonBar className="h-11 w-44" />
        </div>
        <SkeletonBar className="h-56 max-w-[36rem]" />
      </div>
    </Page>
  );
}
