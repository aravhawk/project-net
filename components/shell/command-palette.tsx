"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  ArrowElbowDownLeftIcon,
  BellSimpleIcon,
  BookmarkSimpleIcon,
  BugIcon,
  CompassIcon,
  CubeIcon,
  FileTextIcon,
  FlaskIcon,
  GearSixIcon,
  HammerIcon,
  HashIcon,
  HouseSimpleIcon,
  LightbulbIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  NotePencilIcon,
  QuestionIcon,
  ShieldCheckIcon,
  ShieldStarIcon,
  SquaresFourIcon,
  SunIcon,
  TicketIcon,
  UserIcon,
  type Icon,
} from "@phosphor-icons/react";
import { paletteSearchAction, type PaletteHit } from "@/app/actions/palette";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";
import { startNavigationProgress } from "@/components/shell/navigation-progress";
import { Keycap } from "@/components/ui/kbd";
import { VerifiedMark } from "@/components/member/verified-mark";

type Command = { id: string; label: string; group: string; icon: Icon; keys?: string; meta?: string; verified?: boolean; metaVerified?: boolean; run: () => void };

const isTyping = (el: EventTarget | null) => {
  const t = el as HTMLElement | null;
  return Boolean(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)));
};

/** Open the palette from anywhere (the rail's search row and the phone's search button use this). */
export function openPalette() {
  window.dispatchEvent(new Event("pn:palette"));
}

/**
 * Search and commands for the whole app: members, tags and entries as you type, plus pages and actions. There is no
 * separate search page. Cmd/Ctrl+K or "/" opens it, and so does any page URL with `?search=1` (the installed app's
 * Search shortcut). "g" then a letter goes to a page, "n" starts an entry, "j" and "k" walk a feed.
 */
export function CommandPalette({ handle, staff, administrator = false }: { handle: string; staff: boolean; administrator?: boolean }) {
  const router = useRouter();
  const { setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<PaletteHit[]>([]);
  // The query `hits` answers, so "nothing found" waits for the answer instead of flashing while it loads.
  const [answered, setAnswered] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  const pendingG = useRef(0);

  const go = useCallback(
    (href: string) => {
      setOpen(false);
      startNavigationProgress();
      router.push(href);
    },
    [router],
  );

  const commands = useMemo<Command[]>(() => {
    const nav = (id: string, label: string, href: string, icon: Icon, keys?: string): Command => ({
      id,
      label,
      group: "Go to",
      icon,
      keys,
      run: () => go(href),
    });
    const create = (kind: string, label: string, icon: Icon, keys?: string): Command => ({
      id: `new-${kind}`,
      label,
      group: "Create",
      icon,
      keys,
      run: () => go(`/new?kind=${kind}`),
    });
    const list: Command[] = [
      nav("home", "Home", "/home", HouseSimpleIcon, "G H"),
      nav("discover", "Discover", "/home?feed=discover", CompassIcon, "G D"),
      nav("spaces", "Spaces", "/spaces", SquaresFourIcon, "G S"),
      nav("notifications", "Notifications", "/notifications", BellSimpleIcon, "G N"),
      nav("saved", "Saved", "/saved", BookmarkSimpleIcon, "G B"),
      nav("invites", "Invitations", "/invites", TicketIcon, "G I"),
      nav("profile", "Your profile", `/u/${handle}`, UserIcon, "G P"),
      nav("settings", "Settings", "/settings", GearSixIcon),
      create("project", "New project", CubeIcon, "N"),
      create("research", "New research", FlaskIcon),
      create("ask", "New ask", QuestionIcon),
      create("note", "New note", NotePencilIcon),
      { id: "build", label: "Build an app", group: "Build", icon: HammerIcon, run: () => go("/build") },
      { id: "light", label: "Light theme", group: "Appearance", icon: SunIcon, run: () => (setTheme("light"), setOpen(false)) },
      { id: "dark", label: "Dark theme", group: "Appearance", icon: MoonIcon, run: () => (setTheme("dark"), setOpen(false)) },
      { id: "basics", label: "How it works here", group: "Help", icon: LightbulbIcon, run: () => go("/welcome") },
      { id: "report-bug", label: "Report a bug", group: "Help", icon: BugIcon, run: () => go("/report-bug") },
    ];
    if (administrator) list.splice(8, 0, nav("admin", "Admin", "/admin", ShieldStarIcon));
    if (staff) list.splice(8, 0, nav("mod", "Moderation", "/mod", ShieldCheckIcon));
    return list;
  }, [go, handle, staff, administrator, setTheme]);

  const q = query.trim();
  const items = useMemo<Command[]>(() => {
    const needle = q.toLowerCase();
    const matched = needle ? commands.filter((c) => c.label.toLowerCase().includes(needle)) : commands;
    if (!needle) return matched;
    const found: Command[] = hits.map((h, i) => ({
      id: `hit-${i}-${h.href}`,
      label: h.title,
      meta: h.meta,
      verified: h.type === "member" ? h.verified : false,
      metaVerified: h.type === "entry" ? h.metaVerified : false,
      group: h.type === "member" ? "Members" : h.type === "tag" ? "Tags" : "Entries",
      icon: h.type === "member" ? UserIcon : h.type === "tag" ? HashIcon : FileTextIcon,
      run: () => go(h.href),
    }));
    return [...matched, ...found];
  }, [q, commands, hits, go]);
  const waiting = q.length >= 2 && answered !== q;

  // Live results, debounced. Stale responses are dropped.
  useEffect(() => {
    if (!open || q.length < 2) return;
    let alive = true;
    const t = setTimeout(async () => {
      const res = await paletteSearchAction(q);
      if (!alive) return;
      if (res.ok) setHits(res.data);
      setAnswered(q);
    }, 140);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, open]);

  // Global shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector("[role=dialog]")) return;
      const key = e.key.toLowerCase();
      if (key === "/") {
        e.preventDefault();
        setOpen(true);
        return;
      }
      if (Date.now() - pendingG.current < 900) {
        pendingG.current = 0;
        const dest: Record<string, string> = {
          h: "/home",
          d: "/home?feed=discover",
          s: "/spaces",
          n: "/notifications",
          b: "/saved",
          i: "/invites",
          p: `/u/${handle}`,
        };
        if (dest[key]) {
          e.preventDefault();
          router.push(dest[key]);
        }
        return;
      }
      if (key === "g") {
        pendingG.current = Date.now();
        return;
      }
      if (key === "n") {
        e.preventDefault();
        router.push("/new");
        return;
      }
      if (key === "j" || key === "k") {
        const rows = Array.from(document.querySelectorAll<HTMLAnchorElement>("[data-entry-link]"));
        if (rows.length === 0) return;
        e.preventDefault();
        const at = rows.findIndex((r) => r === document.activeElement);
        const next = rows[Math.min(rows.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)))] ?? rows[0];
        next.focus({ preventScroll: true });
        next.closest("article")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    };
    const onOpen = () => {
      haptic("selection");
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pn:palette", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pn:palette", onOpen);
    };
  }, [handle, router]);

  // The installed app's Search shortcut opens any page with ?search=1. Open once, then take the parameter off the URL.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("search")) return;
    url.searchParams.delete("search");
    window.history.replaceState(window.history.state, "", url);
    openPalette();
  }, []);

  const onOpenChange = (v: boolean) => {
    setOpen(v);
    if (!v) {
      setQuery("");
      setHits([]);
      setAnswered("");
      setActive(0);
    }
  };

  const index = Math.min(active, Math.max(0, items.length - 1));
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  let lastGroup = "";
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-ink/25 duration-200 ease-out-quint data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 dark:bg-black/50" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed top-[12vh] left-1/2 z-50 w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-xl border border-rule-strong bg-popover shadow-paper duration-200 ease-out-quint data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] data-[state=open]:slide-in-from-top-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
        >
          <DialogPrimitive.Title className="sr-only">Search and commands</DialogPrimitive.Title>
          <div className="flex items-center gap-3 border-b border-rule px-4">
            <MagnifyingGlassIcon aria-hidden className="size-[18px] shrink-0 text-ink-3" />
            <input
              role="combobox"
              aria-expanded
              aria-controls="pn-palette-list"
              aria-activedescendant={items[index] ? `pn-cmd-${index}` : undefined}
              aria-label="Search or run a command"
              autoComplete="off"
              spellCheck={false}
              placeholder="Search people, entries, tags, pages"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
                if (e.target.value.trim().length < 2) setHits([]);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((index + 1) % Math.max(1, items.length));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((index - 1 + items.length) % Math.max(1, items.length));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  items[index]?.run();
                }
              }}
              className="h-13 min-w-0 flex-1 bg-transparent py-4 text-base text-ink outline-none placeholder:text-ink-3"
            />
            <Keycap className="hidden sm:inline-flex">Esc</Keycap>
          </div>
          <ul id="pn-palette-list" ref={listRef} role="listbox" className="m-0 max-h-[min(24rem,56vh)] list-none overflow-y-auto p-1.5">
            {items.map((c, i) => {
              const header = c.group !== lastGroup ? c.group : null;
              lastGroup = c.group;
              const Icon = c.icon;
              const on = i === index;
              return (
                <li key={c.id} role="presentation">
                  {header ? <p className="px-2.5 pt-2.5 pb-1 text-xs text-ink-3">{header}</p> : null}
                  <button
                    type="button"
                    role="option"
                    id={`pn-cmd-${i}`}
                    data-index={i}
                    aria-selected={on}
                    tabIndex={-1}
                    onMouseMove={() => setActive(i)}
                    onClick={c.run}
                    data-haptic="selection"
                    className={cn(
                      "flex h-10 w-full items-center gap-3 rounded-md px-2.5 text-left text-[15px] text-ink-2",
                      on && "bg-paper-2 text-ink",
                    )}
                  >
                    <Icon aria-hidden className={cn("size-[18px] shrink-0", on ? "text-signal" : "text-ink-3")} />
                    <span className="flex min-w-0 flex-1 items-center gap-1">
                      <span className="truncate">{c.label}</span>
                      {c.verified ? <VerifiedMark /> : null}
                    </span>
                    {c.meta ? (
                      <span className="flex max-w-[40%] shrink-0 items-center gap-1 text-[13px] text-ink-3">
                        <span className="truncate">{c.meta}</span>
                        {c.metaVerified ? <VerifiedMark /> : null}
                      </span>
                    ) : null}
                    {c.keys ? (
                      <span aria-hidden className="hidden shrink-0 items-center gap-1 sm:flex">
                        {c.keys.split(" ").map((k) => (
                          <Keycap key={k} className="h-5 min-w-5 px-1 text-[11px]">
                            {k}
                          </Keycap>
                        ))}
                      </span>
                    ) : null}
                    {on && !c.keys ? <ArrowElbowDownLeftIcon aria-hidden className="size-3.5 shrink-0 text-ink-3" /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
          {items.length === 0 && !waiting ? (
            <p role="status" className="px-4 pt-1 pb-5 text-[15px] text-ink-2">
              Nothing found for “{q}”. Check the spelling, try fewer words, or search for a handle without the @.
            </p>
          ) : null}
          <p className="hidden items-center gap-4 border-t border-rule px-4 py-2 font-mono text-[11px] text-ink-3 sm:flex">
            <span>↑↓ move</span>
            <span>↵ open</span>
            <span className="ml-auto">J K walk a feed</span>
            <span>N new entry</span>
          </p>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
