"use client";

import Link, { useLinkStatus } from "next/link";
import { motion } from "motion/react";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  BellSimpleIcon,
  BookmarkSimpleIcon,
  HouseSimpleIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  ShieldCheckIcon,
  SquaresFourIcon,
  TicketIcon,
  UserIcon,
  GearSixIcon,
  type Icon,
} from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

export type NavViewer = {
  handle: string;
  legalName: string;
  memberNo: number;
  avatarUrl: string | null;
  role: "member" | "moderator" | "founder";
  invitesAvailable: number;
};

type Item = { href: string; label: string; icon: Icon; match?: (p: string) => boolean; badge?: "notifications" };

export function navItems(v: NavViewer): Item[] {
  const items: Item[] = [
    { href: "/home", label: "Home", icon: HouseSimpleIcon },
    { href: "/spaces", label: "Spaces", icon: SquaresFourIcon, match: (p) => p.startsWith("/spaces") || p.startsWith("/s/") },
    { href: "/search", label: "Search", icon: MagnifyingGlassIcon },
    { href: "/notifications", label: "Notifications", icon: BellSimpleIcon, badge: "notifications" },
    { href: "/saved", label: "Saved", icon: BookmarkSimpleIcon },
    { href: "/invites", label: "Invites", icon: TicketIcon },
    { href: `/u/${v.handle}`, label: "Profile", icon: UserIcon },
    { href: "/settings", label: "Settings", icon: GearSixIcon },
  ];
  if (v.role !== "member") items.push({ href: "/mod", label: "Moderation", icon: ShieldCheckIcon, match: (p) => p.startsWith("/mod") || p.startsWith("/admin") });
  return items;
}

function isActive(item: Item, path: string) {
  return item.match ? item.match(path) : path === item.href || path.startsWith(`${item.href}/`);
}

/** Polls the unread notification count (30s, and on focus). */
export function useUnread() {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/notifications/unread", { cache: "no-store" });
        if (res.ok && alive) setUnread(((await res.json()) as { count: number }).count);
      } catch {
        /* offline; keep last value */
      }
    };
    load();
    const t = setInterval(load, 30_000);
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, []);
  return unread;
}

function UnreadDot({ show, className }: { show: boolean; className?: string }) {
  if (!show) return null;
  return <span aria-label="Unread notifications" className={cn("size-2 rounded-full bg-signal", className)} />;
}

/** The moment a rail link is pressed its marker shows, pulsing until the page arrives. */
function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden className="absolute top-2 bottom-2 left-0 w-[2px] animate-pulse rounded-full bg-signal" /> : null;
}

/** Desktop rail (md: icons only, lg+: labels). */
export function RailNav({ viewer }: { viewer: NavViewer }) {
  const path = usePathname();
  const unread = useUnread();
  const mod = useSyncExternalStore(
    () => () => {},
    () => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl "),
    () => "⌘",
  );
  return (
    <nav aria-label="Primary" className="grid gap-0.5">
      {navItems(viewer).map((item) => {
        const active = isActive(item, path);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            data-haptic="selection"
            title={item.label}
            className={cn(
              "relative flex h-10 items-center gap-3 rounded-md px-2.5 text-[15px] transition-colors md:justify-center lg:justify-start",
              active ? "bg-paper-2 font-medium text-ink" : "text-ink-2 hover:bg-paper-2/70 hover:text-ink",
            )}
          >
            {active ? (
              <motion.span
                aria-hidden
                layoutId="rail-active"
                transition={{ type: "spring", stiffness: 520, damping: 40 }}
                className="absolute top-2 bottom-2 left-0 w-[2px] rounded-full bg-signal"
              />
            ) : (
              <Pending />
            )}
            <Icon weight={active ? "fill" : "regular"} className="size-5 shrink-0" />
            <span className="md:sr-only lg:not-sr-only">{item.label}</span>
            {item.href === "/search" ? (
              <kbd aria-hidden className="ml-auto hidden font-mono text-[11px] text-ink-3 lg:block">
                {mod}K
              </kbd>
            ) : null}
            {item.badge ? <UnreadDot show={unread > 0} className="md:absolute md:top-2 md:right-2 lg:static lg:ml-auto" /> : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** Mobile bottom tab bar. */
export function TabBar({ viewer }: { viewer: NavViewer }) {
  const path = usePathname();
  const unread = useUnread();
  const tabs: Item[] = [
    { href: "/home", label: "Home", icon: HouseSimpleIcon },
    { href: "/spaces", label: "Spaces", icon: SquaresFourIcon, match: (p) => p.startsWith("/spaces") || p.startsWith("/s/") },
    { href: "/new", label: "New", icon: PlusIcon },
    { href: "/notifications", label: "Activity", icon: BellSimpleIcon, badge: "notifications" },
    { href: `/u/${viewer.handle}`, label: "Profile", icon: UserIcon },
  ];
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
    >
      <ul className="grid grid-cols-5">
        {tabs.map((t) => {
          const active = isActive(t, path);
          const Icon = t.icon;
          const isNew = t.href === "/new";
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={active ? "page" : undefined}
                data-haptic="selection"
                className={cn(
                  "relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px]",
                  active ? "text-ink" : "text-ink-3",
                )}
              >
                {isNew ? (
                  <span className="grid size-9 place-items-center rounded-md bg-ink text-paper">
                    <Icon weight="bold" className="size-[18px]" />
                  </span>
                ) : (
                  <>
                    <Icon weight={active ? "fill" : "regular"} className="size-[22px]" />
                    <span>{t.label}</span>
                  </>
                )}
                {isNew ? <span className="sr-only">New entry</span> : null}
                {t.badge ? <UnreadDot show={unread > 0} className="absolute top-2.5 left-[calc(50%+6px)]" /> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
