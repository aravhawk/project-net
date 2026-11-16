"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/** A navigation that finishes inside this window never shows the bar, so fast pages do not flicker. */
const SHOW_AFTER_MS = 250;
/** Safety net: stop the bar if the page never arrives (a click that was handled some other way). */
const GIVE_UP_MS = 12_000;

/** Start the bar from code that navigates without a link (the command palette). */
export function startNavigationProgress() {
  window.dispatchEvent(new Event("pn:navigate"));
}

/**
 * A slim bar across the top of the window while a page change is pending.
 *
 * Route-level loading skeletons (`loading.tsx`) are deliberately not used: React holds back a page for about 300ms after
 * showing a fallback, so on fast pages a skeleton made navigation slower, not quicker. Without one the current page
 * stays on screen until the next is ready, and this bar is the feedback for the (rare) slow navigation.
 *
 * It starts when a link click is handled as a client navigation (Next's Link has called preventDefault by the time the
 * event reaches the document) or when `startNavigationProgress` is called, and ends when the URL changes. It changes
 * the DOM directly, never React state, so a navigation causes no extra renders. Decorative: hidden from assistive tech.
 */
export function NavigationProgress() {
  const bar = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const run = useRef<{ running: boolean; shown: boolean; show?: number; giveUp?: number; reset?: number }>({ running: false, shown: false });

  // The URL changed: the page has arrived.
  useEffect(() => {
    const el = bar.current;
    const r = run.current;
    if (!el || !r.running) return;
    window.clearTimeout(r.show);
    window.clearTimeout(r.giveUp);
    r.running = false;
    if (!r.shown) return;
    r.shown = false;
    el.style.transition = "transform 160ms ease-out";
    el.style.transform = "scaleX(1)";
    window.clearTimeout(r.reset);
    r.reset = window.setTimeout(() => {
      el.style.transition = "opacity 220ms ease-out";
      el.style.opacity = "0";
      r.reset = window.setTimeout(() => {
        el.style.transition = "none";
        el.style.transform = "scaleX(0)";
      }, 240);
    }, 170);
  }, [pathname, search]);

  useEffect(() => {
    const el = bar.current;
    const r = run.current;
    if (!el) return;

    const begin = () => {
      if (r.running) return;
      r.running = true;
      window.clearTimeout(r.reset);
      r.show = window.setTimeout(() => {
        r.shown = true;
        el.style.transition = "none";
        el.style.opacity = "1";
        el.style.transform = "scaleX(0.06)";
        void el.offsetWidth; // commit the starting frame so the climb below animates from it
        el.style.transition = "transform 9s cubic-bezier(0.1, 0.6, 0.2, 1)";
        el.style.transform = "scaleX(0.85)";
      }, SHOW_AFTER_MS);
      r.giveUp = window.setTimeout(() => {
        window.clearTimeout(r.show);
        r.running = false;
        r.shown = false;
        el.style.transition = "opacity 220ms ease-out";
        el.style.opacity = "0";
      }, GIVE_UP_MS);
    };

    const onClick = (e: MouseEvent) => {
      if (!e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      begin();
    };

    document.addEventListener("click", onClick);
    window.addEventListener("pn:navigate", begin);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("pn:navigate", begin);
      window.clearTimeout(r.show);
      window.clearTimeout(r.giveUp);
      window.clearTimeout(r.reset);
    };
  }, []);

  return (
    <div
      ref={bar}
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5 origin-left bg-signal will-change-transform"
      style={{ transform: "scaleX(0)", opacity: 0 }}
    />
  );
}
