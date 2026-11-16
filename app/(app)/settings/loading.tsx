import { ViewTransition } from "react";
import { SkeletonBar } from "@/components/feed/skeleton";

// Settings' layout already draws the page title and the section tabs (it is above this boundary), so this fills
// only the area underneath. A full-page skeleton here would stack a second title and second tab row below the real ones.
// Exit only: when the form arrives it is already in place and the skeleton dissolves over it.
export default function Loading() {
  return (
    <ViewTransition exit="pn-out" default="none">
      <div role="status" aria-label="Loading settings" className="grid gap-7">
        <SkeletonBar className="size-24" />
        <SkeletonBar className="h-24 w-full max-w-[34rem]" />
        <div className="grid max-w-[34rem] gap-6 sm:grid-cols-2">
          <SkeletonBar className="h-10" />
          <SkeletonBar className="h-10" />
        </div>
        <SkeletonBar className="h-10 w-full max-w-[34rem]" />
      </div>
    </ViewTransition>
  );
}
