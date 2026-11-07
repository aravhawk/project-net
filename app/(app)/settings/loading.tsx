import { SkeletonBar } from "@/components/feed/skeleton";
import { Page } from "@/components/shell/page";

export default function Loading() {
  return (
    <Page>
      <div className="grid gap-3 px-4 pt-6 pb-2 sm:px-6 md:pt-10">
        <SkeletonBar className="h-10 w-44" />
        <SkeletonBar className="h-4 w-72 max-w-full" />
      </div>
      <div className="px-4 sm:px-6">
        <div className="flex gap-6 border-b border-rule">
          {["w-16", "w-20", "w-24", "w-[4.5rem]"].map((w) => (
            <SkeletonBar key={w} className={`my-3.5 h-4 ${w}`} />
          ))}
        </div>
      </div>
      <div role="status" aria-label="Loading settings" className="grid gap-7 px-4 pt-8 sm:px-6">
        <SkeletonBar className="size-24" />
        <SkeletonBar className="h-24 w-full max-w-[34rem]" />
        <div className="grid max-w-[34rem] gap-6 sm:grid-cols-2">
          <SkeletonBar className="h-10" />
          <SkeletonBar className="h-10" />
        </div>
        <SkeletonBar className="h-10 w-full max-w-[34rem]" />
      </div>
    </Page>
  );
}
