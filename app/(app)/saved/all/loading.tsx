import { Page } from "@/components/shell/page";
import { FeedSkeleton, PageHeaderSkeleton } from "@/components/feed/skeleton";

export default function Loading() {
  return (
    <Page>
      <PageHeaderSkeleton description />
      <FeedSkeleton />
    </Page>
  );
}
