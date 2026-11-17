import { LocalClock } from "@/components/ui/local-time";
import type { Metadata } from "next";
import Link from "next/link";
import { BellSimpleIcon, ChecksIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listNotifications, unreadCount, type NotificationItem } from "@/lib/notifications/queries";
import { pick, type SearchParams } from "@/lib/feed/params";
import { markAllReadAction } from "@/app/actions/notifications";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { Avatar } from "@/components/member/avatar";
import { Button } from "@/components/ui/button";
import { MarkSeen } from "@/components/notifications/mark-seen";
import { NotificationLink } from "@/components/notifications/notification-link";
import { VerifiedMark } from "@/components/member/verified-mark";

export const metadata: Metadata = { title: "Notifications" };

function dayLabel(d: Date, now: Date) {
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

/**
 * Several signals on the same entry on the same day read as one row ("Karim Haddad and 2 others signaled ...").
 * The newest signal leads; the row is unread while any of them is. Others are counted by distinct member, since
 * someone who signals, withdraws and signals again must not read as several people.
 */
type RowItem = NotificationItem & { ids: string[] };

function collapseSignals(items: NotificationItem[]): RowItem[] {
  const out: RowItem[] = [];
  const lead = new Map<string, { index: number; actors: Set<string> }>();
  for (const item of items) {
    if (item.type !== "signal" || !item.href) {
      out.push({ ...item, ids: [item.id] });
      continue;
    }
    const seen = lead.get(item.href);
    if (!seen) {
      lead.set(item.href, { index: out.length, actors: new Set([item.actor?.id ?? item.id]) });
      out.push({ ...item, ids: [item.id] });
      continue;
    }
    seen.actors.add(item.actor?.id ?? item.id);
    const others = seen.actors.size - 1;
    const first = out[seen.index];
    out[seen.index] = {
      ...first,
      ids: [...first.ids, item.id],
      read: first.read && item.read,
      parts:
        others > 0
          ? { ...first.parts, actor: `${first.actor?.legalName ?? "Someone"} and ${others} ${others === 1 ? "other" : "others"}` }
          : first.parts,
    };
  }
  return out;
}

export default async function NotificationsPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireActiveMember();
  const cursor = pick((await searchParams).before) ?? null;
  const db = await getDb();
  const [{ items, nextCursor }, unread] = await Promise.all([listNotifications(db, viewer.id, { cursor }), unreadCount(db, viewer.id)]);

  const now = new Date();
  const dayGroups: { label: string; items: NotificationItem[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.createdAt, now);
    const last = dayGroups[dayGroups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else dayGroups.push({ label, items: [item] });
  }
  const unreadIds = items.filter((i) => !i.read).map((i) => i.id);
  const groups: { label: string; items: RowItem[] }[] = dayGroups.map((g) => ({ label: g.label, items: collapseSignals(g.items) }));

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
          {groups.map((g) => (
            <section key={g.label} aria-labelledby={`d-${g.label.replace(/\W+/g, "-")}`}>
              <h2 id={`d-${g.label.replace(/\W+/g, "-")}`} className="type-meta px-4 pb-2 sm:px-6">
                {g.label}
              </h2>
              <ul className="divide-y divide-rule border-y border-rule">
                {g.items.map((n) => (
                  <li key={n.id}>
                    <Row n={n} now={now} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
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

function Row({ n, now }: { n: RowItem; now: Date }) {
  const body = (
    <>
      {n.actor ? (
        <Avatar name={n.actor.legalName} src={n.actor.avatarUrl} size={36} />
      ) : (
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-md bg-paper-3 text-ink-2 outline outline-1 -outline-offset-1 outline-ink/10">
          <BellSimpleIcon className="size-[18px]" />
        </span>
      )}
      <span className="min-w-0 flex-1 text-[15px] leading-snug text-ink-2">
        {n.parts.actor ? <ActorName actor={n.actor} text={n.parts.actor} /> : null}
        {n.parts.verb}
        {n.parts.object ? <span className="font-medium text-ink"> {n.parts.object}</span> : null}
      </span>
      {now.getTime() - n.createdAt.getTime() < 86_400_000 ? (
        <time dateTime={n.createdAt.toISOString()} className="type-meta shrink-0 self-start pt-0.5">
          {relativeTime(n.createdAt)}
        </time>
      ) : (
        <LocalClock date={n.createdAt.toISOString()} className="type-meta shrink-0 self-start pt-0.5" />
      )}
    </>
  );
  const cls = cn(
    "relative flex items-start gap-3 px-4 py-3.5 transition-colors duration-700 sm:px-6",
    n.read ? "bg-transparent" : "bg-signal-wash",
  );
  const marker = !n.read ? (
    <>
      <span aria-hidden className="absolute top-[1.4rem] left-1 size-1.5 rounded-full bg-signal sm:left-2.5" />
      <span className="sr-only">Unread. </span>
    </>
  ) : null;
  return n.href ? (
    <NotificationLink href={n.href} ids={n.ids} unread={!n.read}>
      {body}
    </NotificationLink>
  ) : (
    <div className={cls}>
      {marker}
      {body}
    </div>
  );
}

/**
 * The actor in a notification sentence. A grouped one reads "Ada and 3 others": the checkmark belongs to the first
 * name, so it goes right after it, not at the end of the group.
 */
function ActorName({ actor, text }: { actor: { legalName: string; verified: boolean } | null; text: string }) {
  if (!actor?.verified || !text.startsWith(actor.legalName)) return <span className="font-medium text-ink">{text} </span>;
  return (
    <span className="font-medium text-ink">
      {actor.legalName}
      <VerifiedMark className="mx-0.5 inline-block align-text-bottom" />
      {text.slice(actor.legalName.length)}{" "}
    </span>
  );
}
