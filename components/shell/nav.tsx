"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type MouseEvent } from "react";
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
  /** Has connected GitHub, ORCID or a domain: shows the checkmark beside the name. */
  verified: boolean;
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

/**
 * One shared poll of the unread notification count (30s, and on focus), however many nav surfaces are mounted. The
 * rail and the phone tab bar are both in the DOM at every width, so each polling for itself doubled every request.
 * The last value is kept for the session, so a remounted shell never flashes back to "none".
 */
const unreadStore = (() => {
  let count = 0;
  let timer: number | undefined;
  const subs = new Set<() => void>();
  const load = async () => {
    // A tab nobody is looking at does not need to ask; the focus and visibility handlers below catch up on return.
    if (document.visibilityState === "hidden") return;
    try {
      const res = await fetch("/api/notifications/unread", { cache: "no-store" });
      if (!res.ok) return;
      const next = ((await res.json()) as { count: number }).count;
      if (next === count) return;
      count = next;
      subs.forEach((notify) => notify());
    } catch {
      /* offline; keep last value */
    }
  };
  // Returning to the tab fires both focus and visibilitychange, a few milliseconds apart; one request answers both.
  let soon: number | undefined;
  const loadSoon = () => {
    if (soon !== undefined) return;
    soon = window.setTimeout(() => {
      soon = undefined;
      void load();
    }, 50);
  };
  return {
    subscribe(notify: () => void) {
      subs.add(notify);
      if (subs.size === 1) {
        void load();
        timer = window.setInterval(load, 30_000);
        window.addEventListener("focus", loadSoon);
        document.addEventListener("visibilitychange", loadSoon);
      }
      return () => {
        subs.delete(notify);
        if (subs.size === 0) {
          window.clearInterval(timer);
          window.clearTimeout(soon);
          soon = undefined;
          window.removeEventListener("focus", loadSoon);
          document.removeEventListener("visibilitychange", loadSoon);
        }
      };
    },
    get: () => count,
  };
})();

export function useUnread() {
  return useSyncExternalStore(unreadStore.subscribe, unreadStore.get, () => 0);
}

/** Fades in when the first poll answers, instead of popping into the rail a moment after the page is up. */
function UnreadDot({ show, className }: { show: boolean; className?: string }) {
  if (!show) return null;
  return <span aria-label="Unread notifications" className={cn("size-2 rounded-full bg-signal animate-in fade-in-0 duration-300", className)} />;
}

/**
 * Treats a pressed nav link as active at once, before the server has answered, so the marker moves with the finger
 * and not after the page arrives (the same idea as the sliding tab underline). The pressed link counts only while the
 * path is still the one it was pressed on, so it clears itself as soon as the route changes; a timeout covers
 * navigations that never change the path (a redirect back, a failure). Modified clicks open elsewhere and are ignored.
 */
function useIntendedPath(path: string) {
  const [pressed, setPressed] = useState<{ href: string; from: string } | null>(null);
  useEffect(() => {
    if (!pressed) return;
    const t = window.setTimeout(() => setPressed(null), 3000);
    return () => window.clearTimeout(t);
  }, [pressed]);
  const onPress = (href: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    setPressed({ href, from: path });
  };
  return { intended: pressed && pressed.from === path ? pressed.href : path, onPress };
}

/** Height of a rail link (h-10) plus the grid gap (gap-0.5): how far the marker moves per item. */
const RAIL_STEP = "2.625rem";

/** Desktop rail (md: icons only, lg+: labels). */
export function RailNav({ viewer }: { viewer: NavViewer }) {
  const path = usePathname();
  const { intended, onPress } = useIntendedPath(path);
  const unread = useUnread();
  // The shortcut hint depends on the platform, which the server cannot know: draw it once the client has chosen
  // (fading in) rather than printing a Mac key and swapping it for "Ctrl" right after hydration.
  const mod = useSyncExternalStore(
    () => () => {},
    () => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl "),
    () => "",
  );
  const items = navItems(viewer);
  const activeIndex = items.findIndex((item) => isActive(item, intended));
  return (
    <nav aria-label="Primary" className="relative grid gap-0.5">
      {/*
        One marker that slides to the active link with a CSS transform (the compositor animates it: no JavaScript
        animation library, and the server already draws it in the right place). It fades out on pages that are not in
        the rail. Reduced motion turns the transition off globally (app/globals.css).
      */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-2 left-0 h-6 w-[2px] rounded-full bg-signal transition-[transform,opacity] duration-300 ease-out-quint",
          activeIndex < 0 && "opacity-0",
        )}
        style={{ transform: `translateY(calc(${Math.max(activeIndex, 0)} * ${RAIL_STEP}))` }}
      />
      {items.map((item) => {
        const active = isActive(item, intended);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onPress(item.href)}
            aria-current={isActive(item, path) ? "page" : undefined}
            data-haptic="selection"
            title={item.label}
            className={cn(
              "relative flex h-10 items-center gap-3 rounded-md px-2.5 text-[15px] transition-colors md:justify-center lg:justify-start",
              active ? "bg-paper-2 font-medium text-ink" : "text-ink-2 hover:bg-paper-2/70 hover:text-ink",
            )}
          >
            <Icon weight={active ? "fill" : "regular"} className="size-5 shrink-0" />
            <span className="md:sr-only lg:not-sr-only">{item.label}</span>
            {item.href === "/search" && mod ? (
              <kbd aria-hidden className="ml-auto hidden font-mono text-[11px] text-ink-3 animate-in fade-in-0 duration-300 lg:block">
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
  const { intended, onPress } = useIntendedPath(path);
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
      className="fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-paper/95 pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] backdrop-blur-md [view-transition-name:pn-tabbar] md:hidden"
    >
      <ul className="grid grid-cols-5">
        {tabs.map((t) => {
          const active = isActive(t, intended);
          const Icon = t.icon;
          const isNew = t.href === "/new";
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                onClick={onPress(t.href)}
                aria-current={isActive(t, path) ? "page" : undefined}
                data-haptic="selection"
                className={cn(
                  "relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] transition-colors",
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
