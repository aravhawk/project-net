import type { Metadata } from "next";
import Link from "next/link";
import { BellSimpleIcon, ChecksIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listNotifications, unreadCount } from "@/lib/notifications/queries";
import { pick, type SearchParams } from "@/lib/feed/params";
import { markAllReadAction } from "@/app/actions/notifications";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { NotificationList } from "@/components/notifications/notification-list";
import { MarkSeen } from "@/components/notifications/mark-seen";

export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireActiveMember();
  const cursor = pick((await searchParams).before) ?? null;
  const db = await getDb();
  const [{ items, nextCursor }, unread] = await Promise.all([listNotifications(db, viewer.id, { cursor }), unreadCount(db, viewer.id)]);

  const now = new Date().toISOString();
  const unreadIds = items.filter((i) => !i.read).map((i) => i.id);
  return (
    <Page>
      <PageHeader
        title="Notifications"
        description={unread > 0 ? `${unread} unread.` : "You’re all caught up."}
        actions={
          unread > 0 ? (
            <form action={markAllReadAction}>
              <Button type="submit" variant="outline" size="sm" data-haptic="tap">
                <ChecksIcon /> Mark all read
              </Button>
            </form>
          ) : null
        }
      />
      <MarkSeen ids={unreadIds} />

      {items.length === 0 ? (
        <EmptyState
          icon={<BellSimpleIcon />}
          title="Nothing yet"
          body="Comments, replies, mentions, signals, new followers, and updates to projects you watch will show up here."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/home?feed=discover">Open Discover</Link>
            </Button>
          }
        />
      ) : (
        <div className="grid gap-8">
          <NotificationList items={items} now={now} />
          {nextCursor ? (
            <div className="px-4 sm:px-6">
              <Button asChild variant="outline">
                <Link href={`/notifications?before=${encodeURIComponent(nextCursor)}`}>Older notifications</Link>
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Page>
  );
}
