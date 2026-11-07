import { SkeletonBar } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading" className="mt-6 divide-y divide-rule border-y border-rule">
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="grid gap-3 px-4 py-6 sm:px-6">
          <SkeletonBar className="h-3 w-28" />
          <SkeletonBar className="h-6 w-2/3" />
          <SkeletonBar className="h-4 w-full max-w-xl" />
          <SkeletonBar className="h-4 w-3/5" />
        </div>
      ))}
    </div>
  );
}
